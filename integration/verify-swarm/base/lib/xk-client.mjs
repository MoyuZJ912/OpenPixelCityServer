// verifier-1 独立 WebSocket 客户端（不 import private-server 任何模块）。
// 复刻 cc.1f122.js GNetWork:
//   - 连接时 $useKey=1, $useIdx=-3；outDatas 在 useIdx===-3 时整包丢弃
//   - 收 10006 后回调 setUseParam(s2e3q,k2e3y)，并立刻发 10002
//   - outDatas 帧含 seq 字节；checkDatas 读 totalLen/id 时临时 XOR key，
//     payload 再 encodeByKey(key,26,32)（S→C 无内层 id）
// le=true 为真实客户端（小端）；le=false 用于对照当前服务端的大端实现。
import fs from "node:fs";
import {
  encodeFields,
  decodeFields,
  buildCSFrame,
  xorByKey,
  parseServerFrameClient,
  hex,
} from "./codec.mjs";

export const DEFAULT_PROTO =
  (process.env.XK_ROOT ? process.env.XK_ROOT.replace(/\/$/, "") : new URL("../../../../..", import.meta.url).pathname.replace(/\/$/, "")) + "/_meta/xkpro.decoded.json";

export function loadProtocol(file = DEFAULT_PROTO) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

export class XkClient {
  constructor({ url, proto, le = true, autoPing = true, label = "", log = () => {} }) {
    this.url = url;
    this.proto = proto || loadProtocol();
    this.le = le;
    this.autoPing = autoPing;
    this.label = label;
    this.log = log;
    this.ws = null;
    this.buffer = new Uint8Array(0);
    this.key = 1;       // inServer(): this.$useKey=1
    this.useIdx = -3;   // constructor: this.$useIdx=-3
    this.all = [];      // 所有解出的 S→C
    this.unconsumed = [];
    this.waiters = [];
    this.rawFrames = [];
    this.sentFrames = [];
    this.decodeErrors = [];
    this.unknownIds = [];
    this.handshakeSeen = null;
    this.useIdxDrops = 0;
    this.closeCode = null;
  }

  open(timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.url);
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      const timer = setTimeout(() => {
        reject(new Error(`open timeout after ${timeoutMs}ms`));
      }, timeoutMs);
      ws.onopen = () => {
        clearTimeout(timer);
        resolve();
      };
      ws.onerror = () => {
        clearTimeout(timer);
        reject(new Error("websocket error"));
      };
      ws.onclose = (ev) => {
        this.closeCode = ev.code;
        for (const w of this.waiters) {
          w.reject(new Error(`socket closed (${ev.code}) while waiting ${w.id}`));
        }
        this.waiters = [];
      };
      ws.onmessage = (ev) => {
        let u8;
        if (ev.data instanceof ArrayBuffer) u8 = new Uint8Array(ev.data);
        else if (ArrayBuffer.isView(ev.data)) u8 = new Uint8Array(ev.data.buffer, ev.data.byteOffset, ev.data.byteLength);
        else u8 = new TextEncoder().encode(String(ev.data));
        this.rawFrames.push({ len: u8.length, hex: hex(u8), at: Date.now() });
        const merged = new Uint8Array(this.buffer.length + u8.length);
        merged.set(this.buffer, 0);
        merged.set(u8, this.buffer.length);
        this.buffer = merged;
        this._drain();
      };
    });
  }

  _drain() {
    for (;;) {
      // 与 checkDatas 一致：先尝试用当前 key 读 totalLen/id
      const frame = this.buffer;
      if (frame.length < 6) return;
      const r = parseServerFrameClient(frame.slice(), this.key, this.le);
      if (r.status === "wait") return; // 客户端把 rdpos 置 0，等下一段
      if (r.status === "bad") {
        this.decodeErrors.push({ kind: "frame", reason: r.reason, id: r.id });
        return;
      }
      const totalLen = r.rawTotalLen;
      let n = totalLen - 2;
      if (n < 0) n = 0;
      this.buffer = frame.slice(6 + n);
      this._handleFrame(r.id, r.codecBytes);
    }
  }

  _handleFrame(id, codecBytes) {
    const fields = this.proto.s1toc2[String(id)];
    if (!fields) {
      this.unknownIds.push(id);
      this.log(`[${this.label}] S2C unknown id=${id} (真实客户端会 bclfdayin 丢弃)`);
      return;
    }
    let msg;
    try {
      msg = decodeFields(fields, codecBytes, this.le);
    } catch (e) {
      this.decodeErrors.push({ kind: "decode", id, message: e.message, hex: hex(codecBytes) });
      this.log(`[${this.label}] S2C decode FAIL id=${id}: ${e.message}`);
      return;
    }
    const rec = { id, msg, at: Date.now(), hex: hex(codecBytes) };
    this.all.push(rec);
    this.unconsumed.push(rec);
    // 立刻唤醒等待者；已经交给等待者的消息不再留在 unconsumed（否则会被重复消费）
    for (let i = 0; i < this.waiters.length; i++) {
      if (this.waiters[i].id === id) {
        const w = this.waiters.splice(i, 1)[0];
        const ui = this.unconsumed.lastIndexOf(rec);
        if (ui >= 0) this.unconsumed.splice(ui, 1);
        w.resolve(rec);
        break;
      }
    }
    if (id === 10006) {
      this.handshakeSeen = msg;
      this.log(`[${this.label}] S2C 10006 ${JSON.stringify(msg)} -> setUseParam(${msg.s2e3q},${msg.k2e3y})`);
      this.key = msg.k2e3y;
      this.useIdx = msg.s2e3q;
      if (this.autoPing) this.send(10002, {});
    } else {
      this.log(`[${this.label}] S2C ${id} ${JSON.stringify(msg).slice(0, 240)}`);
    }
  }

  /** 模拟 outDatas：id 不在 c1tos2 / useIdx===-3 / compress 失败 → 不发送。 */
  send(id, obj = {}) {
    if (this.useIdx === -3) {
      this.useIdxDrops++;
      this.log(`[${this.label}] drop C2S ${id}: useIdx=-3 (真实客户端此时不发)`);
      return false;
    }
    const fields = this.proto.c1tos2[String(id)];
    if (!fields) {
      this.log(`[${this.label}] drop C2S ${id}: not in c1tos2`);
      return false;
    }
    let codecBytes;
    try {
      codecBytes = encodeFields(fields, fields.length ? obj : {}, this.le);
    } catch (e) {
      this.log(`[${this.label}] compress failed C2S ${id}: ${e.message}`);
      return false;
    }
    const seq = this.useIdx;
    const frame = buildCSFrame(id, codecBytes, this.key, seq, this.le);
    this.ws.send(frame);
    this.sentFrames.push({ id, seq, len: frame.length, hex: hex(frame) });
    this.useIdx = seq >= 127 ? 0 : seq + 1;
    return { frame, seq };
  }

  sendRaw(u8) {
    this.ws.send(u8);
  }

  waitFor(id, timeoutMs = 3000) {
    const i = this.unconsumed.findIndex((r) => r.id === id);
    if (i >= 0) return Promise.resolve(this.unconsumed.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        const idx = this.waiters.findIndex((w) => w.timer === timer);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`timeout waiting S2C ${id}`));
      }, timeoutMs);
      this.waiters.push({ id, resolve, reject, timer });
    });
  }

  messagesSince(index) {
    return this.all.slice(index);
  }

  async close() {
    try {
      if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) {
        const closed = new Promise((res) => {
          const t = setTimeout(res, 500);
          this.ws.addEventListener("close", () => { clearTimeout(t); res(); }, { once: true });
        });
        this.ws.close();
        await closed;
      }
    } catch {}
  }
}

/** 给不可解码/坏帧测试用：直接调 encode 但返回空帧等。 */
export function rawXorEdge(buf, key, front, back) {
  return xorByKey(buf, key, front, back);
}
