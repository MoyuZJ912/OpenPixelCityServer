// 测试用临时黑色客户端：按真实客户端 GNetWork 帧格式收发（与 integration/kova-verify 一致）。
// - 首包 10006 用 key=1，解出 s2e3q/k2e3y 后切 key=22（默认）
// - C→S: [u32 3+codecLen][u16 id][u8 seq][codec]，整帧 xorEdge(32,32)
// - S→C: [u32 2+codecLen][u16 id][codec]，整帧 xorEdge(32,32)
// - 帧头 u16/u32 全部小端（客户端 DataView littleEndian=true）
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket } from "ws";
import * as codec from "../../src/codec/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PROTO_PATH = path.resolve(process.env.XK_ROOT || path.resolve(HERE, "../../../.."), "_meta/xkpro.decoded.json");

export function xorEdge(buf, front, back, key) {
  const n = buf.length;
  const c = Math.min(front, n);
  for (let i = 0; i < c; i++) buf[i] ^= key & 0xff;
  const h = Math.min(back, n - c);
  for (let i = n - h; i < n; i++) buf[i] ^= key & 0xff;
}

export function buildClientCSFrame(id, codecBytes, seq, key) {
  const codecLen = codecBytes.length;
  const frame = new Uint8Array(7 + codecLen);
  const dv = new DataView(frame.buffer);
  dv.setUint32(0, 3 + codecLen, true);
  dv.setUint16(4, id, true);
  frame[6] = seq & 255;
  frame.set(codecBytes, 7);
  xorEdge(frame, 32, 32, key);
  return frame;
}

export function parseServerSCFrame(frame, key) {
  const g = frame instanceof Uint8Array ? frame.slice() : new Uint8Array(frame).slice();
  if (g.length < 6) throw new Error(`short S->C frame: ${g.length}`);
  xorEdge(g, 32, 32, key);
  const dv = new DataView(g.buffer, g.byteOffset, g.byteLength);
  const totalLen = dv.getUint32(0, true);
  const id = dv.getUint16(4, true);
  if (totalLen < 2 || totalLen - 2 > g.length - 6) {
    throw new Error(`bad S->C frame totalLen=${totalLen} bytes=${g.length} id=${id}`);
  }
  return { id, codec: g.slice(6, 6 + totalLen - 2) };
}

export class WireClient {
  constructor({ host = "127.0.0.1", port, log = () => {}, proto = null } = {}) {
    this.host = host;
    this.port = port;
    this.log = log;
    this.proto = proto || codec.loadProtocol(PROTO_PATH);
    this.key = 1;
    this.seq = 39;
    this.seen = [];
    this.messages = [];
    this.waiters = new Map();
    this.closeWaiters = [];
    this.closed = false;
    this.closeCode = null;
    this.decodeErrors = [];
  }

  get url() {
    return `ws://${this.host}:${this.port}/xkminirelease_1`;
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.ws = new WebSocket(this.url);
      this.ws.binaryType = "nodebuffer";
      this.ws.once("open", () => resolve(this));
      this.ws.once("error", (e) => reject(e instanceof Error ? e : new Error("ws error")));
      this.ws.on("error", () => {});
      this.ws.on("close", (code) => {
        this.closed = true;
        this.closeCode = code;
        for (const w of this.closeWaiters.splice(0)) w(code);
      });
      this.ws.on("message", (data, isBinary) => {
        try {
          const fr = parseServerSCFrame(data, this.key);
          if (!isBinary) throw new Error("text frame from server");
          if (fr.id === 10006) {
            const fields = this.proto.s1toc2.get(10006) || [];
            const msg = codec.decodeFields(fields, fr.codec);
            this.key = msg.k2e3y;
            this.seq = msg.s2e3q;
          }
          const fields = this.proto.s1toc2.get(fr.id);
          if (!fields) throw new Error(`no s1toc2 schema for ${fr.id}`);
          const msg = codec.decodeFields(fields, fr.codec);
          this.messages.push({ id: fr.id, msg, at: Date.now() });
          const list = this.waiters.get(fr.id);
          if (list && list.length) {
            const w = list.shift();
            w(msg);
          } else {
            this.seen.push({ id: fr.id, msg });
          }
        } catch (e) {
          this.decodeErrors.push(e.message);
          this.log(`client decode error: ${e.message}`);
        }
      });
    });
  }

  send(id, obj = {}) {
    const fields = this.proto.c1tos2.get(id) || [];
    const codecBytes = fields.length ? codec.encodeFields(fields, obj) : new Uint8Array(0);
    const seq = this.seq;
    this.seq = seq >= 127 ? 0 : seq + 1;
    this.ws.send(buildClientCSFrame(id, codecBytes, seq, this.key));
  }

  sendRaw(bytes) {
    this.ws.send(bytes);
  }

  sendText(text) {
    this.ws.send(text);
  }

  waitFor(id, timeout = 4000) {
    const idx = this.seen.findIndex((x) => x.id === id);
    if (idx >= 0) return Promise.resolve(this.seen.splice(idx, 1)[0].msg);
    return new Promise((resolve, reject) => {
      const list = this.waiters.get(id) || [];
      const wrap = (msg) => {
        clearTimeout(t);
        resolve(msg);
      };
      const t = setTimeout(() => {
        const arr = this.waiters.get(id) || [];
        const i = arr.indexOf(wrap);
        if (i >= 0) arr.splice(i, 1);
        reject(new Error(`timeout waiting S->C ${id}`));
      }, timeout);
      list.push(wrap);
      this.waiters.set(id, list);
    });
  }

  waitClose(timeout = 4000) {
    if (this.closed) return Promise.resolve(this.closeCode);
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("timeout waiting ws close")), timeout);
      this.closeWaiters.push((code) => {
        clearTimeout(t);
        resolve(code);
      });
    });
  }

  close() {
    try { this.ws.close(); } catch {}
  }
}

export { codec };
