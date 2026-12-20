// 指尖像素城 私有服协议编解码器（W01 codec）
//
// 规格来源（优先级）：integration/SWARM-CONTRACT.md §0.3/§2.1（2026-12-20 裁决：
// 帧格式以真实客户端 cc.1f122.js GNetWork.outDatas/checkDatas 源码为准）。
//
// 字段（全部小端：客户端 cc.1f122.js 的 CCByte 构造里 `$curEndian=!0`，
// 并直接作为 DataView get/set 的 littleEndian 参数；故 true=小端）：
//   int8/uint8/int16/uint16/int32/uint32 : 定长整数
//   string : u16 长度 + UTF-8 字节
//   int64  : 线上先写低 32 位（uint32），再写高 32 位（int32）；
//            解码返回 "高~低" 字符串；编码同时接受 number 与 "h~l"。
//   array  : 空数组写 u16(0)；非空写 int16 长度 + 逐项按 fields 编码（可嵌套）。
//
// 帧（key 默认 22，连接首个 10006 用 INITIAL_KEY=1）：
//   C→S : [totalLen:u32 LE = 3+codecLen][id:u16 LE][seq:u8][codec]
//   S→C : [totalLen:u32 LE = 2+codecLen][id:u16 LE][codec]
//   整帧 XOR：先异或前 min(32,len) 字节，再异或“剩余部分”末尾
//   min(32, len-32) 字节（len<=front+back 时全帧 XOR 一次；长帧中间不清）。
//
// 注意：旧版 integration/verify-dsh/frame_sim.mjs 的 buildCS/parseCS 用的是
// “整帧首 32 + 整帧末 32”两段，与客户端 encodeByKey 在帧长 < 64 时不同；
// 本实现遵循真实客户端源码（见 test/codec/frames.test.mjs 的差异记录）。

import fs from "node:fs";

export const USE_KEY = 22;
export const USE_IDX = 39;
export const INITIAL_KEY = 1;

const U32_MAX = 0xffffffff;
const EMPTY = new Uint8Array(0);

// ---------- 基础工具 ----------

function toUint8Array(input, what = "bytes") {
  if (input instanceof Uint8Array) return input; // 含 Buffer
  if (input instanceof ArrayBuffer) return new Uint8Array(input);
  if (ArrayBuffer.isView(input)) return new Uint8Array(input.buffer, input.byteOffset, input.byteLength);
  throw new TypeError(`${what}: expected Uint8Array/Buffer/ArrayBuffer/DataView`);
}

/** 与客户端 CCByte.encodeByKey(key, front, back) 完全一致。 */
export function xorEdge(buf, key, front, back) {
  const n = buf.length;
  const o = key & 0xff;
  if (front <= 0 && back <= 0) {
    for (let i = 0; i < n; i++) buf[i] ^= o;
    return;
  }
  const c = front > 0 ? Math.min(front, n) : 0;
  for (let i = 0; i < c; i++) buf[i] ^= o;
  if (back > 0) {
    const rest = n - c;
    const h = Math.min(back, rest);
    for (let i = n - h; i < n; i++) buf[i] ^= o;
  }
}

// ---------- 编码器 ----------

class Writer {
  constructor(capacity = 64) {
    this.buf = new Uint8Array(capacity);
    this.len = 0;
    this.dv = new DataView(this.buf.buffer);
  }

  ensure(n) {
    const need = this.len + n;
    if (need <= this.buf.length) return;
    let cap = this.buf.length > 0 ? this.buf.length : 64;
    while (cap < need) cap *= 2;
    const nb = new Uint8Array(cap);
    nb.set(this.buf.subarray(0, this.len));
    this.buf = nb;
    this.dv = new DataView(nb.buffer);
  }

  u8(v) { this.ensure(1); this.dv.setUint8(this.len, v); this.len += 1; }
  i8(v) { this.ensure(1); this.dv.setInt8(this.len, v); this.len += 1; }
  u16(v) { this.ensure(2); this.dv.setUint16(this.len, v, true); this.len += 2; }
  i16(v) { this.ensure(2); this.dv.setInt16(this.len, v, true); this.len += 2; }
  u32(v) { this.ensure(4); this.dv.setUint32(this.len, v >>> 0, true); this.len += 4; }
  i32(v) { this.ensure(4); this.dv.setInt32(this.len, v | 0, true); this.len += 4; }

  bytes(a) {
    if (a.length === 0) return;
    this.ensure(a.length);
    this.buf.set(a, this.len);
    this.len += a.length;
  }

  utf(s) {
    const bytes = Buffer.from(String(s), "utf8");
    if (bytes.length > 0xffff) {
      throw new RangeError(`string UTF-8 length ${bytes.length} exceeds u16 prefix (65535)`);
    }
    this.u16(bytes.length);
    this.bytes(bytes);
  }

  result() {
    return this.buf.slice(0, this.len);
  }
}

// ---------- 读取器 ----------

class Reader {
  constructor(input) {
    const b = toUint8Array(input);
    this.buf = b;
    this.dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    this.pos = 0;
  }

  need(n) {
    if (this.pos + n > this.buf.length) {
      throw new RangeError(`truncated message: need ${n} byte(s) at offset ${this.pos}, have ${this.buf.length - this.pos}`);
    }
  }

  u8() { this.need(1); const v = this.dv.getUint8(this.pos); this.pos += 1; return v; }
  i8() { this.need(1); const v = this.dv.getInt8(this.pos); this.pos += 1; return v; }
  u16() { this.need(2); const v = this.dv.getUint16(this.pos, true); this.pos += 2; return v; }
  i16() { this.need(2); const v = this.dv.getInt16(this.pos, true); this.pos += 2; return v; }
  u32() { this.need(4); const v = this.dv.getUint32(this.pos, true); this.pos += 4; return v; }
  i32() { this.need(4); const v = this.dv.getInt32(this.pos, true); this.pos += 4; return v; }

  utf() {
    const n = this.u16();
    if (n === 0) return "";
    this.need(n);
    const s = Buffer.from(this.buf.subarray(this.pos, this.pos + n)).toString("utf8");
    this.pos += n;
    return s;
  }
}

// ---------- int64 ----------

/**
 * 把 number / bigint / "h~l" 字符串解析成高 32 位（有符号 int32 范围）与
 * 低 32 位（无符号 uint32 范围）。
 */
function parseInt64(value, name) {
  let hi;
  let lo;

  if (typeof value === "bigint") {
    if (value < -(1n << 63n) || value > (1n << 63n) - 1n) {
      throw new RangeError(`int64 field ${name}: value out of signed 64-bit range`);
    }
    lo = Number(value & 0xffffffffn);
    hi = Number(value >> 32n); // BigInt 算术右移，得到有符号高 32 位
  } else if (typeof value === "number") {
    if (!Number.isFinite(value) || !Number.isInteger(value)) {
      throw new TypeError(`int64 field ${name}: number must be a finite integer`);
    }
    if (!Number.isSafeInteger(value)) {
      throw new RangeError(`int64 field ${name}: number is outside the safe integer range; use "h~l"`);
    }
    const b = BigInt(value);
    lo = Number(b & 0xffffffffn);
    hi = Number(b >> 32n);
  } else if (typeof value === "string") {
    const s = value.trim();
    if (s.includes("~")) {
      const parts = s.split("~").map((p) => p.trim());
      if (parts.length !== 2 || !/^[+-]?\d+$/.test(parts[0]) || !/^[+-]?\d+$/.test(parts[1])) {
        throw new TypeError(`int64 field ${name}: expected "h~l" decimal string, got ${JSON.stringify(value)}`);
      }
      hi = Number(parts[0]);
      lo = Number(parts[1]);
      if (!Number.isSafeInteger(hi) || hi < -2147483648 || hi > 2147483647) {
        throw new RangeError(`int64 field ${name}: high word ${parts[0]} out of int32 range`);
      }
      if (!Number.isSafeInteger(lo) || lo < -2147483648 || lo > U32_MAX) {
        throw new RangeError(`int64 field ${name}: low word ${parts[1]} out of uint32 range`);
      }
      lo = lo >>> 0; // 与客户端 setUInt 的 ToUint32 一致（负数按位回绕）
    } else {
      if (!/^[+-]?\d+$/.test(s)) {
        throw new TypeError(`int64 field ${name}: expected number or "h~l" string, got ${JSON.stringify(value)}`);
      }
      const b = BigInt(s);
      if (b < -(1n << 63n) || b > (1n << 63n) - 1n) {
        throw new RangeError(`int64 field ${name}: value out of signed 64-bit range`);
      }
      lo = Number(b & 0xffffffffn);
      hi = Number(b >> 32n);
    }
  } else {
    throw new TypeError(`int64 field ${name}: expected number, bigint or "h~l" string`);
  }

  if (!Number.isSafeInteger(hi) || hi < -2147483648 || hi > 2147483647) {
    throw new RangeError(`int64 field ${name}: high word out of int32 range`);
  }
  return { hi: hi | 0, lo: lo >>> 0 };
}

function writeInt64(w, value, name) {
  const { hi, lo } = parseInt64(value, name);
  w.u32(lo); // 低 32 位，uint32 小端
  w.i32(hi); // 高 32 位，int32 小端
}

// ---------- 字段级编码/解码 ----------

function assertFields(fields) {
  if (!Array.isArray(fields)) throw new TypeError("fields must be an array");
}

function encodeInto(fields, obj, w) {
  assertFields(fields);
  if (fields.length === 0) return; // 空表：客户端 compress 直接成功，忽略 obj
  if (obj === null || obj === undefined) {
    throw new TypeError("cannot encode null/undefined message for non-empty fields");
  }
  for (const f of fields) {
    if (!f || typeof f !== "object") throw new TypeError("field definition must be an object");
    const name = f.name;
    const v = obj[name];
    if (v === null || v === undefined) {
      throw new Error(`missing field: ${name}`);
    }
    switch (f.type) {
      case "int8": w.i8(v); break;
      case "uint8": w.u8(v); break;
      case "int16": w.i16(v); break;
      case "uint16": w.u16(v); break;
      case "int32": w.i32(v); break;
      case "uint32": w.u32(v); break;
      case "string": w.utf(v); break;
      case "int64": writeInt64(w, v, name); break;
      case "array": {
        if (!Array.isArray(v)) throw new TypeError(`field ${name}: expected array`);
        if (v.length === 0) { w.u16(0); break; }
        if (v.length > 32767) throw new RangeError(`field ${name}: array length ${v.length} exceeds int16 max 32767`);
        if (!Array.isArray(f.fields)) throw new TypeError(`field ${name}: array definition missing fields[]`);
        w.i16(v.length);
        for (const item of v) encodeInto(f.fields, item, w);
        break;
      }
      default:
        throw new Error(`field ${name}: unknown type ${JSON.stringify(f.type)}`);
    }
  }
}

function decodeInto(fields, r) {
  assertFields(fields);
  const out = {};
  for (const f of fields) {
    if (!f || typeof f !== "object") throw new TypeError("field definition must be an object");
    switch (f.type) {
      case "int8": out[f.name] = r.i8(); break;
      case "uint8": out[f.name] = r.u8(); break;
      case "int16": out[f.name] = r.i16(); break;
      case "uint16": out[f.name] = r.u16(); break;
      case "int32": out[f.name] = r.i32(); break;
      case "uint32": out[f.name] = r.u32(); break;
      case "string": out[f.name] = r.utf(); break;
      case "int64": {
        const lo = r.u32();
        const hi = r.i32();
        out[f.name] = `${hi}~${lo}`; // 始终是字符串
        break;
      }
      case "array": {
        if (!Array.isArray(f.fields)) throw new TypeError(`field ${f.name}: array definition missing fields[]`);
        const h = r.i16();
        const arr = [];
        if (h > 0) {
          for (let i = 0; i < h; i++) arr.push(decodeInto(f.fields, r));
        }
        out[f.name] = arr;
        break;
      }
      default:
        throw new Error(`field ${f.name}: unknown type ${JSON.stringify(f.type)}`);
    }
  }
  return out;
}

export function encodeFields(fields, obj) {
  assertFields(fields);
  const w = new Writer();
  encodeInto(fields, obj, w);
  return w.result();
}

export function decodeFields(fields, bytesOrBuf) {
  assertFields(fields);
  const r = new Reader(bytesOrBuf);
  const out = decodeInto(fields, r);
  if (r.pos !== r.buf.length) {
    throw new Error(`trailing bytes after decoding: consumed ${r.pos} of ${r.buf.length}`);
  }
  return out;
}

export const encodeMessage = encodeFields;
export const decodeMessage = decodeFields;

// ---------- 协议表 ----------

export function loadProtocol(protoPath) {
  let raw;
  if (protoPath instanceof URL) {
    raw = JSON.parse(fs.readFileSync(protoPath, "utf8"));
  } else if (typeof protoPath === "string") {
    raw = JSON.parse(fs.readFileSync(protoPath, "utf8"));
  } else if (protoPath && typeof protoPath === "object") {
    raw = protoPath; // 允许直接传已解析对象
  } else {
    throw new TypeError("protoPath must be a file path, URL or parsed protocol object");
  }

  if (!raw || typeof raw !== "object" || raw.c1tos2 === null || typeof raw.c1tos2 !== "object") {
    throw new Error("protocol table missing c1tos2");
  }
  if (raw.s1toc2 === null || typeof raw.s1toc2 !== "object") {
    throw new Error("protocol table missing s1toc2");
  }

  const build = (groupName) => {
    const map = new Map();
    for (const [key, fields] of Object.entries(raw[groupName])) {
      const id = Number(key);
      if (!Number.isInteger(id) || id < 0 || id > 0xffff) {
        throw new Error(`${groupName}: invalid protocol id ${JSON.stringify(key)}`);
      }
      assertFields(fields);
      if (map.has(id)) throw new Error(`${groupName}: duplicate protocol id ${id}`);
      map.set(id, fields);
    }
    return map;
  };

  return {
    c1tos2: build("c1tos2"),
    s1toc2: build("s1toc2"),
    raw,
  };
}

// ---------- 帧 ----------

function assertU16(id, name = "id") {
  if (!Number.isInteger(id) || id < 0 || id > 0xffff) {
    throw new RangeError(`${name}: expected integer 0..65535, got ${id}`);
  }
}

function assertU32Length(n, name = "length") {
  if (!Number.isInteger(n) || n < 0 || n > U32_MAX) {
    throw new RangeError(`${name}: expected uint32, got ${n}`);
  }
}

function assertU8(v, name) {
  if (!Number.isInteger(v) || v < 0 || v > 0xff) {
    throw new RangeError(`${name}: expected integer 0..255, got ${v}`);
  }
}

/** C→S 帧：`[totalLen=3+codecLen][id][seq][codec]`，整帧 XOR(32,32)。 */
export function buildCSFrame(id, codecBytes = EMPTY, key = USE_KEY, seq = 0) {
  assertU16(id);
  assertU8(seq, "seq");
  const codec = toUint8Array(codecBytes ?? EMPTY, "codecBytes");
  const totalLen = 3 + codec.length;
  assertU32Length(totalLen, "totalLen");
  const frame = new Uint8Array(7 + codec.length);
  const dv = new DataView(frame.buffer);
  dv.setUint32(0, totalLen, true);
  dv.setUint16(4, id, true);
  dv.setUint8(6, seq);
  frame.set(codec, 7);
  xorEdge(frame, key, 32, 32);
  return frame;
}

/**
 * 解 C→S 帧。长度非法（<7 字节、totalLen<3、payload 超出帧尾）返回 null，
 * 不抛异常。帧内多余的尾随字节被忽略。
 */
export function parseCSFrame(frame, key = USE_KEY) {
  const f = toUint8Array(frame, "frame");
  if (f.length < 7) return null;
  const g = f.slice();
  xorEdge(g, key, 32, 32);
  const dv = new DataView(g.buffer, g.byteOffset, g.byteLength);
  const totalLen = dv.getUint32(0, true);
  const id = dv.getUint16(4, true);
  const seq = dv.getUint8(6);
  if (totalLen < 3) return null;
  const payloadLen = totalLen - 3;
  if (payloadLen > g.length - 7) return null;
  return { id, seq, payload: g.slice(7, 7 + payloadLen) };
}

/** S→C 帧：`[totalLen=2+codecLen][id][codec]`，整帧 XOR(32,32)（无内层 id）。 */
export function buildSCFrame(id, codecBytes = EMPTY, key = USE_KEY) {
  assertU16(id);
  const codec = toUint8Array(codecBytes ?? EMPTY, "codecBytes");
  const totalLen = 2 + codec.length;
  assertU32Length(totalLen, "totalLen");
  const frame = new Uint8Array(6 + codec.length);
  const dv = new DataView(frame.buffer);
  dv.setUint32(0, totalLen, true);
  dv.setUint16(4, id, true);
  frame.set(codec, 6);
  xorEdge(frame, key, 32, 32);
  return frame;
}

/**
 * 解 S→C 帧（buildSCFrame 的逆；服务端侧或 10006 首包验证用）。
 * 客户端 checkDatas 等价流程：读 totalLen/id 时临时 XOR key，随后对
 * totalLen-2 字节 codec 再执行 encodeByKey(key,26,32)；两次 XOR 抵消后
 * 得到的正是本函数还原出的明文 codec。长度非法返回 null。
 */
export function parseSCFrame(frame, key = USE_KEY) {
  const f = toUint8Array(frame, "frame");
  if (f.length < 6) return null;
  const g = f.slice();
  xorEdge(g, key, 32, 32);
  const dv = new DataView(g.buffer, g.byteOffset, g.byteLength);
  const totalLen = dv.getUint32(0, true);
  const id = dv.getUint16(4, true);
  if (totalLen < 2) return null;
  const payloadLen = totalLen - 2;
  if (payloadLen > g.length - 6) return null;
  return { id, codec: g.slice(6, 6 + payloadLen) };
}
