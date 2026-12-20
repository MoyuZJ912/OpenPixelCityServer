// verifier-2 独立 WS 客户端：模拟真实客户端 GNetWork 帧行为。
// - 连接时 key=1；收到 10006 后 setUseParam(s2e3q,k2e3y)，seq 从 s2e3q 起。
// - C→S [3+len][id][seq][codec]，S→C [2+len][id][codec]。
// - 每个 S→C 用 s1toc2 严格解码（必须恰好消费全部 codec 字节）。
import { createRequire } from "node:module";
import { encodeFields, decodeFields, buildCSFrame, parseSCFrame, hex } from "./codec.mjs";

const require = createRequire(new URL("../../../private-server/package.json", import.meta.url));
const WebSocket = require("ws");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export class AuditClient {
  constructor({ url, proto, label = "", onLog = () => {} }) {
    this.url = url;
    this.proto = proto;
    this.label = label;
    this.onLog = onLog;
    this.ws = null;
    this.key = 1;
    this.seq = -3;
    this.opened = false;
    this.handshake = null;
    this.frames = [];
    this.unconsumed = [];
    this.waiters = [];
    this.decodeErrors = [];
    this.unknownIds = [];
    this.sent = [];
    this.rawSent = [];
    this.closed = null;
    this.le = true; // 真实客户端 CCByte.$curEndian=true；2026-12-20 15:21 后服务端已切小端
    this.lastError = null;
    this.autoPing = true;
    this.handshakeWaiters = [];
  }

  open(timeoutMs = 5000) {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`open timeout: no 10006 handshake within ${timeoutMs}ms`));
      }, timeoutMs);
      const ws = new WebSocket(this.url);
      this.ws = ws;
      ws.on("open", () => {
        this.opened = true;
      });
      ws.on("message", (data, isBinary) => {
        if (!isBinary) {
          this.decodeErrors.push({ kind: "non-binary-frame", at: Date.now(), hex: hex(data) });
          return;
        }
        this._onMessage(Buffer.from(data));
        if (!settled && this.handshake) {
          settled = true;
          clearTimeout(timer);
          resolve(this.handshake);
        }
      });
      ws.on("error", (e) => {
        this.lastError = String(e && e.message ? e.message : e);
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(e);
        }
        this._failWaiters(new Error(`ws error: ${this.lastError}`));
      });
      ws.on("close", (code) => {
        this.closed = code;
        if (this.waiters.length) this._failWaiters(new Error(`socket closed (${code})`));
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error(`socket closed before handshake (${code})`));
        }
      });
    });
  }

  _onMessage(bytes) {
    let parsed;
    try {
      parsed = parseSCFrame(bytes, this.key, this.le);
    } catch (e) {
      this.decodeErrors.push({ kind: "frame-parse", at: Date.now(), message: e.message, hex: hex(bytes) });
      return;
    }
    if (!parsed.ok) {
      this.decodeErrors.push({ kind: "frame", at: Date.now(), message: parsed.reason, errorId: parsed.id, hex: hex(bytes) });
      return;
    }
    const fields = this.proto.s1toc2[String(parsed.id)];
    if (!fields) {
      this.unknownIds.push({ id: parsed.id, at: Date.now(), codecLen: parsed.codec.length });
      return;
    }
    let msg;
    try {
      msg = decodeFields(fields, parsed.codec, this.le);
    } catch (e) {
      this.decodeErrors.push({
        kind: "decode",
        id: parsed.id,
        at: Date.now(),
        message: e.message,
        codecLen: parsed.codec.length,
        hex: hex(parsed.codec).slice(0, 240),
      });
      return;
    }
    const frame = {
      index: this.frames.length,
      id: parsed.id,
      msg,
      at: Date.now(),
      rawLen: bytes.length,
      codecLen: parsed.codec.length,
      totalLen: parsed.totalLen,
      extraBytes: parsed.extraBytes,
    };
    this.frames.push(frame);
    if (parsed.extraBytes) {
      this.decodeErrors.push({
        kind: "frame-extra-bytes",
        id: parsed.id,
        at: Date.now(),
        extraBytes: parsed.extraBytes,
      });
    }
    if (parsed.id === 10006 && this.key === 1) {
      this.handshake = { id: 10006, msg, key: msg.k2e3y, seq: msg.s2e3q, at: Date.now() };
      this.key = msg.k2e3y;
      this.seq = msg.s2e3q;
      if (this.autoPing) {
        try { this.send(10002, {}); } catch (e) {
          this.decodeErrors.push({ kind: "auto-ping", message: e.message });
        }
      }
    }
    const wi = this.waiters.findIndex((w) => w.id != null && w.id === parsed.id);
    if (wi >= 0) {
      const w = this.waiters.splice(wi, 1)[0];
      clearTimeout(w.timer);
      w.resolve(frame);
    } else {
      this.unconsumed.push(frame);
    }
  }

  _failWaiters(err) {
    for (const w of this.waiters.splice(0)) {
      clearTimeout(w.timer);
      w.reject(err);
    }
  }

  send(id, obj = {}) {
    if (this.seq === -3) throw new Error("client not handshaken (seq=-3, real client would drop)");
    const fields = this.proto.c1tos2[String(id)];
    if (!fields) throw new Error(`id ${id} not in c1tos2 (real client would drop)`);
    const codec = encodeFields(fields, fields.length ? obj : {}, this.le);
    const frame = buildCSFrame(id, codec, this.key, this.seq, this.le);
    this.ws.send(frame);
    const rec = { id, seq: this.seq, at: Date.now(), frameLen: frame.length, hex: hex(frame).slice(0, 200) };
    this.sent.push(rec);
    this.seq = this.seq >= 127 ? 0 : this.seq + 1;
    return rec;
  }

  sendRaw(bytes) {
    const b = Buffer.from(bytes);
    this.ws.send(b);
    this.rawSent.push({ at: Date.now(), len: b.length, hex: hex(b).slice(0, 200) });
  }

  sendText(text) {
    this.ws.send(String(text));
    this.rawSent.push({ at: Date.now(), len: Buffer.byteLength(text), text: String(text).slice(0, 80) });
  }

  waitFor(id, timeoutMs = 1500) {
    const i = this.unconsumed.findIndex((f) => f.id === id);
    if (i >= 0) return Promise.resolve(this.unconsumed.splice(i, 1)[0]);
    return new Promise((resolve, reject) => {
      const waiter = { id, resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        const idx = this.waiters.indexOf(waiter);
        if (idx >= 0) this.waiters.splice(idx, 1);
        reject(new Error(`timeout waiting S2C ${id} (${timeoutMs}ms)`));
      }, timeoutMs);
      this.waiters.push(waiter);
    });
  }

  dropUnconsumed(id) {
    const before = this.unconsumed.length;
    this.unconsumed = this.unconsumed.filter((f) => f.id !== id);
    return before - this.unconsumed.length;
  }

  async waitQuiet(quietMs = 150, maxMs = 2000) {
    const started = Date.now();
    let lastCount = this.frames.length;
    let lastAt = Date.now();
    while (Date.now() - started < maxMs) {
      await sleep(20);
      if (this.frames.length !== lastCount) {
        lastCount = this.frames.length;
        lastAt = Date.now();
      } else if (Date.now() - lastAt >= quietMs) {
        return;
      }
    }
  }

  framesSince(index) {
    return this.frames.slice(index);
  }

  async close() {
    try {
      if (this.ws && (this.ws.readyState === 0 || this.ws.readyState === 1)) {
        await new Promise((res) => {
          const t = setTimeout(res, 600);
          this.ws.once("close", () => { clearTimeout(t); res(); });
          this.ws.close();
        });
      }
    } catch { /* ignore */ }
  }
}
