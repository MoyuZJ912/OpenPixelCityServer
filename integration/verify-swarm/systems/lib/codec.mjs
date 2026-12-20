// verifier-2 独立协议编解码（不 import private-server 任何模块）。
// 依据：SWARM-CONTRACT.md §0.3/§0.4、指尖像素城/_meta/xkpro.decoded.json。
// 默认大端（服务端当前实现与契约 §0.4 约定）；le=true 仅用于复现真实客户端的
// cc.1f122.js DataView(..., true) 小端行为（见 endianProbe 结果）。
// 帧：
//   C→S [totalLen:u32=3+codecLen][id:u16][seq:u8][codec]，整帧 encodeByKey(key,32,32)
//   S→C [totalLen:u32=2+codecLen][id:u16][codec]，整帧 encodeByKey(key,32,32)
// 字段：全部大端；string=u16+utf8；array 空=u16(0)，非空=i16 长度+逐项；
//       int64 先写低 uint32 再写高 int32，解码为 "高~低" 字符串。

export const INITIAL_KEY = 1;
export const USE_KEY = 22;
export const USE_SEQ = 39;

function bufOf(x) {
  if (Buffer.isBuffer(x)) return x;
  if (x instanceof Uint8Array) return Buffer.from(x.buffer, x.byteOffset, x.byteLength);
  if (x instanceof ArrayBuffer) return Buffer.from(x);
  throw new TypeError("expected bytes");
}

export function hex(x) {
  return Buffer.from(bufOf(x)).toString("hex");
}

export function xorEdge(buf, key, front = 32, back = 32) {
  const b = Buffer.from(bufOf(buf));
  const n = b.length;
  const k = key & 0xff;
  if (front <= 0 && back <= 0) {
    for (let i = 0; i < n; i++) b[i] ^= k;
    return b;
  }
  const c = front > 0 ? Math.min(front, n) : 0;
  for (let i = 0; i < c; i++) b[i] ^= k;
  if (back > 0) {
    const rest = n - c;
    const h = Math.min(back, rest);
    for (let i = n - h; i < n; i++) b[i] ^= k;
  }
  return b;
}

// 为 le 单独实现一套字节序写读，避免上面的 swap 技巧引入错误。
class Writer2 {
  constructor(le, cap = 256) { this.le = !!le; this.buf = Buffer.alloc(cap); this.len = 0; }
  ensure(n) {
    if (this.len + n <= this.buf.length) return;
    const nb = Buffer.alloc(Math.max(this.buf.length * 2, this.len + n + 64));
    this.buf.copy(nb, 0, 0, this.len);
    this.buf = nb;
  }
  u8(v) { this.ensure(1); this.buf.writeUInt8(v >>> 0 & 0xff, this.len); this.len += 1; }
  i8(v) { this.ensure(1); this.buf.writeInt8(v | 0, this.len); this.len += 1; }
  u16(v) { this.ensure(2); if (this.le) this.buf.writeUInt16LE(v >>> 0, this.len); else this.buf.writeUInt16BE(v >>> 0, this.len); this.len += 2; }
  i16(v) { this.ensure(2); if (this.le) this.buf.writeInt16LE(v | 0, this.len); else this.buf.writeInt16BE(v | 0, this.len); this.len += 2; }
  u32(v) { this.ensure(4); if (this.le) this.buf.writeUInt32LE(v >>> 0, this.len); else this.buf.writeUInt32BE(v >>> 0, this.len); this.len += 4; }
  i32(v) { this.ensure(4); if (this.le) this.buf.writeInt32LE(v | 0, this.len); else this.buf.writeInt32BE(v | 0, this.len); this.len += 4; }
  raw(b) { this.ensure(b.length); b.copy(this.buf, this.len); this.len += b.length; }
  utf(s) {
    const b = Buffer.from(String(s), "utf8");
    if (b.length > 0xffff) throw new RangeError("string too long");
    this.ensure(2 + b.length);
    this.u16(b.length);
    b.copy(this.buf, this.len);
    this.len += b.length;
  }
  result() { return this.buf.subarray(0, this.len); }
}

class Reader {
  constructor(buf, le) { this.buf = bufOf(buf); this.pos = 0; this.le = !!le; }
  need(n) {
    if (this.pos + n > this.buf.length) throw new RangeError(`truncated at ${this.pos}: need ${n}, have ${this.buf.length - this.pos}`);
  }
  u8() { this.need(1); const v = this.buf.readUInt8(this.pos); this.pos += 1; return v; }
  i8() { this.need(1); const v = this.buf.readInt8(this.pos); this.pos += 1; return v; }
  u16() { this.need(2); const v = this.le ? this.buf.readUInt16LE(this.pos) : this.buf.readUInt16BE(this.pos); this.pos += 2; return v; }
  i16() { this.need(2); const v = this.le ? this.buf.readInt16LE(this.pos) : this.buf.readInt16BE(this.pos); this.pos += 2; return v; }
  u32() { this.need(4); const v = this.le ? this.buf.readUInt32LE(this.pos) : this.buf.readUInt32BE(this.pos); this.pos += 4; return v; }
  i32() { this.need(4); const v = this.le ? this.buf.readInt32LE(this.pos) : this.buf.readInt32BE(this.pos); this.pos += 4; return v; }
  utf() {
    const n = this.u16();
    this.need(n);
    const s = this.buf.subarray(this.pos, this.pos + n).toString("utf8");
    this.pos += n;
    return s;
  }
}

function int64Parts(value, name) {
  let b;
  if (typeof value === "bigint") b = value;
  else if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value)) throw new TypeError(`int64 ${name}: not integer`);
    b = BigInt(value);
  } else if (typeof value === "string") {
    const s = value.trim();
    if (s.includes("~")) {
      const [hs, ls] = s.split("~");
      const hi = BigInt(hs.trim() || "0");
      const lo = BigInt(ls.trim() || "0");
      b = (hi << 32n) + (lo & 0xffffffffn);
    } else if (/^[+-]?\d+$/.test(s)) b = BigInt(s);
    else throw new TypeError(`int64 ${name}: bad string ${JSON.stringify(value)}`);
  } else throw new TypeError(`int64 ${name}: bad type`);
  if (b < -(1n << 63n) || b > (1n << 63n) - 1n) throw new RangeError(`int64 ${name}: out of range`);
  const lo = Number(b & 0xffffffffn);
  const hi = Number(b >> 32n);
  return { hi, lo };
}

function encodeInto(fields, obj, w) {
  for (const f of fields || []) {
    const v = obj ? obj[f.name] : undefined;
    if (v === undefined || v === null) throw new Error(`missing field ${f.name}`);
    switch (f.type) {
      case "int8": w.i8(v); break;
      case "uint8": w.u8(v); break;
      case "int16": w.i16(v); break;
      case "uint16": w.u16(v); break;
      case "int32": w.i32(v); break;
      case "uint32": w.u32(v); break;
      case "string": w.utf(v); break;
      case "int64": { const { hi, lo } = int64Parts(v, f.name); w.u32(lo); w.i32(hi); break; }
      case "array": {
        if (!Array.isArray(v)) throw new TypeError(`array ${f.name}: not array`);
        if (v.length === 0) { w.u16(0); break; }
        if (v.length > 32767) throw new RangeError(`array ${f.name}: too long`);
        w.i16(v.length);
        for (const item of v) encodeInto(f.fields || [], item, w);
        break;
      }
      default: throw new Error(`unknown field type ${f.type} (${f.name})`);
    }
  }
}

function decodeInto(fields, r) {
  const out = {};
  for (const f of fields || []) {
    switch (f.type) {
      case "int8": out[f.name] = r.i8(); break;
      case "uint8": out[f.name] = r.u8(); break;
      case "int16": out[f.name] = r.i16(); break;
      case "uint16": out[f.name] = r.u16(); break;
      case "int32": out[f.name] = r.i32(); break;
      case "uint32": out[f.name] = r.u32(); break;
      case "string": out[f.name] = r.utf(); break;
      case "int64": { const lo = r.u32(); const hi = r.i32(); out[f.name] = `${hi}~${lo}`; break; }
      case "array": {
        const h = r.i16();
        const arr = [];
        if (h > 0) for (let i = 0; i < h; i++) arr.push(decodeInto(f.fields || [], r));
        out[f.name] = arr;
        break;
      }
      default: throw new Error(`unknown field type ${f.type} (${f.name})`);
    }
  }
  return out;
}

export function encodeFields(fields, obj, le = false) {
  const w = new Writer2(le);
  encodeInto(fields, obj, w);
  return w.result();
}

export function decodeFields(fields, bytes, le = false) {
  const r = new Reader(bytes, le);
  const out = decodeInto(fields, r);
  if (r.pos !== r.buf.length) {
    throw new Error(`trailing bytes: consumed ${r.pos} of ${r.buf.length}`);
  }
  return out;
}

export function buildCSFrame(id, codecBytes, key = USE_KEY, seq = 0, le = false) {
  const body = bufOf(codecBytes || Buffer.alloc(0));
  const frame = Buffer.alloc(7 + body.length);
  if (le) {
    frame.writeUInt32LE(3 + body.length, 0);
    frame.writeUInt16LE(id, 4);
  } else {
    frame.writeUInt32BE(3 + body.length, 0);
    frame.writeUInt16BE(id, 4);
  }
  frame.writeUInt8(seq & 0xff, 6);
  body.copy(frame, 7);
  return xorEdge(frame, key, 32, 32);
}

export function parseSCFrame(frame, key = USE_KEY, le = false) {
  const f = bufOf(frame);
  if (f.length < 6) return { ok: false, reason: `frame too short (${f.length})` };
  const g = xorEdge(f, key, 32, 32);
  const totalLen = le ? g.readUInt32LE(0) : g.readUInt32BE(0);
  const id = le ? g.readUInt16LE(4) : g.readUInt16BE(4);
  if (totalLen < 2) return { ok: false, id, reason: `totalLen ${totalLen} < 2` };
  const codecLen = totalLen - 2;
  if (6 + codecLen > g.length) return { ok: false, id, totalLen, reason: `truncated: need ${codecLen} codec bytes, have ${g.length - 6}` };
  const extra = g.length - (6 + codecLen);
  return { ok: true, id, totalLen, codec: g.subarray(6, 6 + codecLen), extraBytes: extra };
}

export function buildSCFrame(id, codecBytes, key = USE_KEY, le = false) {
  const body = bufOf(codecBytes || Buffer.alloc(0));
  const frame = Buffer.alloc(6 + body.length);
  if (le) {
    frame.writeUInt32LE(2 + body.length, 0);
    frame.writeUInt16LE(id, 4);
  } else {
    frame.writeUInt32BE(2 + body.length, 0);
    frame.writeUInt16BE(id, 4);
  }
  body.copy(frame, 6);
  return xorEdge(frame, key, 32, 32);
}

export function i64ToBigInt(v) {
  if (typeof v === "string" && v.includes("~")) {
    const [hi, lo] = v.split("~").map((x) => BigInt(x.trim() || "0"));
    return (hi << 32n) + (lo & 0xffffffffn);
  }
  return BigInt(v);
}

export function i64ToNumber(v) {
  const b = i64ToBigInt(v);
  return Number(b);
}

export function i64FromNumber(n) {
  const b = BigInt(Math.trunc(n));
  const lo = Number(b & 0xffffffffn);
  const hi = Number(b >> 32n);
  return `${hi}~${lo}`;
}
