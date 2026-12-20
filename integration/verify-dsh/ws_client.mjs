// DSH 黑盒测试客户端（2026-12-20 修订：小端 + 真实客户端 outDatas/checkDatas 帧格式）。
// 用法：node ws_client.mjs --host 127.0.0.1 --port 9001 [--channel 1023513_823 --uid 100001 --ver 1.3.1046000003]
// 依赖：Node 24 内置 WebSocket；不依赖服务端 codec（独立实现，用于验收 A5–A7）。
import fs from "node:fs";
import { USE_KEY, INITIAL_KEY, xorEdge } from "./frame_sim.mjs";

const SRC = process.env.XK_ROOT || new URL("../../..", import.meta.url).pathname.replace(/\/$/, "");
const PROTO = JSON.parse(fs.readFileSync(`${SRC}/_meta/xkpro.decoded.json`, "utf8"));
const KEY = USE_KEY; // 22

// ---------- CCByte 兼容的编解码（全部小端） ----------
export class Buf {
  constructor(u8) { this.b = u8 ? Uint8Array.from(u8) : new Uint8Array(1024); this.w = u8 ? u8.length : 0; this.r = 0; this.dv = new DataView(this.b.buffer); }
  need(n) { if (this.w + n > this.b.length) { const nb = new Uint8Array(Math.max(this.b.length * 2, this.w + n)); nb.set(this.b); this.b = nb; this.dv = new DataView(nb.buffer); } }
  u8(v) { this.need(1); this.dv.setUint8(this.w, v & 255); this.w++; }
  i8(v) { this.need(1); this.dv.setInt8(this.w, v); this.w++; }
  u16(v) { this.need(2); this.dv.setUint16(this.w, v, true); this.w += 2; }
  i16(v) { this.need(2); this.dv.setInt16(this.w, v, true); this.w += 2; }
  u32(v) { this.need(4); this.dv.setUint32(this.w, v >>> 0, true); this.w += 4; }
  i32(v) { this.need(4); this.dv.setInt32(this.w, v | 0, true); this.w += 4; }
  utf(s) { const e = Buffer.from(String(s), "utf8"); this.need(2 + e.length); this.dv.setUint16(this.w, e.length, true); this.w += 2; this.b.set(e, this.w); this.w += e.length; }
  bytes(a) { this.need(a.length); this.b.set(a, this.w); this.w += a.length; }
  get avail() { return this.w - this.r; }
  ru8() { if (this.r + 1 > this.w) return 0; const v = this.b[this.r]; this.r++; return v; }
  ri8() { if (this.r + 1 > this.w) return 0; const v = this.dv.getInt8(this.r); this.r++; return v; }
  ru16() { if (this.r + 2 > this.w) return 0; const v = this.dv.getUint16(this.r, true); this.r += 2; return v; }
  ri16() { if (this.r + 2 > this.w) return 0; const v = this.dv.getInt16(this.r, true); this.r += 2; return v; }
  ru32() { if (this.r + 4 > this.w) return 0; const v = this.dv.getUint32(this.r, true); this.r += 4; return v; }
  ri32() { if (this.r + 4 > this.w) return 0; const v = this.dv.getInt32(this.r, true); this.r += 4; return v; }
  rutf() { const n = this.ru16(); if (n <= 0) return ""; if (this.r + n > this.w) { this.r = this.w; return ""; } const s = Buffer.from(this.b.subarray(this.r, this.r + n)).toString("utf8"); this.r += n; return s; }
  slice() { return this.b.subarray(0, this.w); }
}
export { decodeFields as _d };
export function encodeFields(fields, obj, out = new Buf()) {
  if (!fields.length) return out;
  if (obj == null) throw new Error("null msg");
  for (const f of fields) {
    const v = obj[f.name];
    if (v === null || v === undefined) throw new Error(`missing field ${f.name}`);
    switch (f.type) {
      case "int8": out.i8(v); break;
      case "uint8": out.u8(v); break;
      case "int16": out.i16(v); break;
      case "uint16": out.u16(v); break;
      case "int32": out.i32(v); break;
      case "uint32": out.u32(v); break;
      case "string": out.utf(v); break;
      case "int64": { const [hi, lo] = String(v).includes("~") ? String(v).split("~").map(Number) : [0, Number(v)]; out.u32(lo >>> 0); out.i32(hi | 0); break; }
      case "array": {
        if (!Array.isArray(v)) throw new Error(`field ${f.name} not array`);
        if (!v.length) { out.u16(0); break; }
        out.i16(v.length);
        for (const item of v) encodeFields(f.fields, item, out);
        break;
      }
      default: throw new Error(`unknown type ${f.type}`);
    }
  }
  return out;
}
export function decodeFields(fields, inp) {
  if (!fields.length) return {};
  const o = {};
  for (const f of fields) {
    switch (f.type) {
      case "int8": o[f.name] = inp.ri8(); break;
      case "uint8": o[f.name] = inp.ru8(); break;
      case "int16": o[f.name] = inp.ri16(); break;
      case "uint16": o[f.name] = inp.ru16(); break;
      case "int32": o[f.name] = inp.ri32(); break;
      case "uint32": o[f.name] = inp.ru32(); break;
      case "string": o[f.name] = inp.rutf(); break;
      case "int64": { const lo = inp.ru32(), hi = inp.ri32(); o[f.name] = `${hi}~${lo}`; break; }
      case "array": { const h = inp.ri16(); const arr = []; if (h > 0) for (let i = 0; i < h; i++) arr.push(decodeFields(f.fields, inp)); o[f.name] = arr; break; }
      default: throw new Error(`unknown type ${f.type}`);
    }
  }
  return o;
}

// ---------- 帧（与 integration/SWARM-CONTRACT.md §0.3 一致） ----------
export function buildCS(id, codec, seq = 39, key = KEY) {
  const f = new Uint8Array(7 + codec.length);
  const dv = new DataView(f.buffer);
  dv.setUint32(0, 3 + codec.length, true); dv.setUint16(4, id, true); f[6] = seq & 255; f.set(codec, 7);
  xorEdge(f, key, 32, 32);
  return f;
}
export function parseSC(f, key = KEY) {
  const g = f.slice();
  xorEdge(g, key, 32, 32);
  const dv = new DataView(g.buffer, g.byteOffset, g.byteLength);
  const n = dv.getUint32(0, true), id = dv.getUint16(4, true);
  if (n < 2 || n - 2 > g.length - 6) throw new Error("len");
  return { id, codec: g.slice(6, 6 + n - 2) };
}

// ---------- 会话 ----------
export class KovaClient {
  constructor({ host = "127.0.0.1", port, log = () => {} } = {}) { this.url = `ws://${host}:${port}/xkminirelease_1`; this.log = log; this.seen = []; this.waiters = new Map(); this.key = INITIAL_KEY; this.seq = 39; }
  connect() {
    return new Promise((res, rej) => {
      const ws = new WebSocket(this.url);
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      ws.onopen = () => res();
      ws.onerror = () => rej(new Error("ws error"));
      ws.onclose = () => this.log("ws closed");
      ws.onmessage = (ev) => {
        try {
          const fr = parseSC(new Uint8Array(ev.data), this.key);
          if (fr.id === 10006) this.key = KEY;
          const fields = PROTO.s1toc2[String(fr.id)] || [];
          const msg = decodeFields(fields, new Buf(fr.codec));
          this.seen.push({ id: fr.id, msg });
          this.log("S2C", fr.id, JSON.stringify(msg).slice(0, 300));
          const list = this.waiters.get(fr.id); if (list?.length) { const w = list.shift(); w(msg); }
        } catch (e) { this.log("decode error", e.message); this.decodeErrors = (this.decodeErrors || 0) + 1; }
      };
    });
  }
  waitFor(id, timeout = 5000) {
    const hit = this.seen.find(x => x.id === id);
    if (hit) { this.seen.splice(this.seen.indexOf(hit), 1); return Promise.resolve(hit.msg); }
    return new Promise((res, rej) => {
      const t = setTimeout(() => rej(new Error(`timeout waiting ${id}`)), timeout);
      const wrap = (m) => { clearTimeout(t); res(m); };
      if (!this.waiters.has(id)) this.waiters.set(id, []);
      this.waiters.get(id).push(wrap);
    });
  }
  send(id, obj = {}) {
    const fields = PROTO.c1tos2[String(id)];
    if (!fields) throw new Error(`unknown C->S id ${id}`);
    const codec = encodeFields(fields, fields.length ? obj : {}).slice();
    const seq = this.seq; this.seq = seq >= 127 ? 0 : seq + 1;
    this.ws.send(buildCS(id, codec, seq));
  }
  close() { try { this.ws.close(); } catch {} }
}

// ---------- 自检：A5–A7 登录链路 ----------
if (process.argv[1]?.endsWith("ws_client.mjs")) {
  const arg = (k, d) => { const i = process.argv.indexOf("--" + k); return i > 0 ? process.argv[i + 1] : d; };
  const host = arg("host", "127.0.0.1"), port = Number(arg("port", "0"));
  if (!port) { console.log("用法: node ws_client.mjs --port <ws端口>"); process.exit(2); }
  const uid = arg("uid", "100001"), channel = arg("channel", "1023513_823"), ver = arg("ver", "1.3.46");
  const c = new KovaClient({ host, port, log: (s) => console.log("  ", s) });
  const results = [];
  const check = (name, ok, detail = "") => { results.push({ name, ok: !!ok }); console.log(ok ? "PASS" : "FAIL", name, detail); };
  try {
    await c.connect();
    const m06 = await c.waitFor(10006, 4000).catch(() => null);
    check("A5: 首包 10006 解出 {s2e3q:39,k2e3y:22}", m06 && m06.s2e3q === 39 && m06.k2e3y === 22, JSON.stringify(m06));
    c.send(10002);
    const m02 = await c.waitFor(10002, 3000).catch(() => null);
    check("A6a: 10002 心跳回包 t2i3me>0", m02 && typeof m02.t2i3me === "number" && m02.t2i3me > 0, JSON.stringify(m02));
    const j = { os: "windows", client_ori_version: ver, evtInfo: { share_id: 0, share_time: 0, is_new: 0 }, client_id: "823", pid: "823", gid: "1023513", goodShow: 0, location: "local", username: "kova-test", timestamp: Date.now() };
    c.send(10000, { p2l3atform: "1023513", s2e3rver_id: 1, a2c3count: uid, c2h3annel: channel, t2i3mestamp: Date.now() >>> 0, t2o3ken: "local-token-" + uid, c2l3ient_ver: ver, j2s3on: JSON.stringify(j), c2o3okie: "" });
    const m00 = await c.waitFor(10000, 4000).catch(() => null);
    check("A6b: 10000 登录成功 c2o3de=1 且 c2l3ient_ver=93", m00 && m00.c2o3de === 1 && m00.c2l3ient_ver === "93", JSON.stringify(m00)?.slice(0, 300));
    let roleId = null;
    if (m00 && Array.isArray(m00.p2l3ayer_list) && m00.p2l3ayer_list.length > 0) {
      roleId = m00.p2l3ayer_list[0].p2l3ayer_id;
      console.log("  已有角色:", JSON.stringify(m00.p2l3ayer_list[0]));
    } else {
      c.send(10004);
      const m04 = await c.waitFor(10004, 4000).catch(() => null);
      check("A6c: 10004 创建角色 c2o3de=1 且 p2l3ayer_id 合法", m04 && m04.c2o3de === 1 && typeof m04.p2l3ayer_id === "string" && m04.p2l3ayer_id.length > 0, JSON.stringify(m04));
      roleId = m04?.p2l3ayer_id;
      if (m04) {
        c.send(11716, { n2a3me: "KovaTest", s2e3x: 1 });
        const m716 = await c.waitFor(11716, 4000).catch(() => null);
        check("A6d: 11716 角色创建确认 c2o3de!=0", m716 && m716.c2o3de !== 0, JSON.stringify(m716));
      }
    }
    if (roleId) {
      c.send(10005, { p2l3ayer_id: roleId });
      const m05 = await c.waitFor(10005, 4000).catch(() => null);
      check("A7a: 10005 进入角色 c2o3de!=0", m05 && m05.c2o3de !== 0, JSON.stringify(m05));
      // 10003 仅存在于 s1toc2；由服务端在 10005 成功后主动推送（C→S 表无表项）
      const m03 = await c.waitFor(10003, 4000).catch(() => null);
      check("A7b: 10003 推送含 t2i3me/o2p3en_time", m03 && typeof m03.t2i3me === "number" && typeof m03.o2p3en_time === "number", JSON.stringify(m03));
      // 主城首轮（客户端 10005 成功后自动发）
      for (const id of [16800, 16850, 18101, 18102, 18117, 18121, 18128, 18134, 23100]) {
        const fields = PROTO.c1tos2[String(id)] || [];
        const data = {};
        for (const f of fields) data[f.name] = f.type === "string" ? "" : f.type === "int64" ? "0~0" : f.type === "array" ? [] : 0;
        c.send(id, data);
        const m = await c.waitFor(id, 3000).catch(() => null);
        check(`C1: ${id} 首轮回包`, !!m, m ? "" : "timeout");
      }
    }
  } catch (e) {
    console.log("EXCEPTION", e.message);
    check("连接/流程", false, e.message);
  } finally { c.close(); }
  const bad = results.filter(r => !r.ok);
  console.log(bad.length ? `FAILED ${bad.length}/${results.length}` : `ALL_OK ${results.length}`);
  process.exit(bad.length ? 1 : 0);
}
