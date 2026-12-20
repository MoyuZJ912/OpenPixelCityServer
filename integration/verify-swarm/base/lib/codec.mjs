// verifier-1 独立编解码器。
// 不 import private-server 的任何模块；全部从真实客户端源码推导：
//   指尖像素城/app/cocos-js/cc.1f122.js
//     CCByte:   `this.$curEndian=!0` (offset ~1470520)
//     setUInt / getUInt / setShort / getShort / setUTF / getUTF:
//               DataView 方法第二个参数直接传 this.$curEndian (true) => 小端
//     getDeUInt/getDeUShort: decryptByte(key,N) -> read -> decryptByte(key,N)
//     encodeByKey(front,back): 前一版 front 字节 XOR；剩余部分末尾 back 字节 XOR
//     EH/CH int64: 低 32 位 setUInt、高 32 位 setInt；线上 "h~l" 字符串
//     GNetWork.outDatas: totalLen = codecLen+3, setUInt(totalLen), setUShort(id),
//                        setByte(useIdx), setBytes(codec), encodeByKey(key,32,32)
//     GNetWork.checkDatas: getDeUInt(key) totalLen, getDeUShort(key) id,
//                        (totalLen-2) 字节 payload -> encodeByKey(key,26,32)
//
// 为了能对"当前实现按大端的假设"做对照测试，这里的 endian 参数 (le=true/false)
// 由测试显式选择；le=true 是真实客户端，le=false 是 SWARM-CONTRACT §0.4 写的
// "全部大端"（实现所采用的）。

export const STATE = {
  source: {
    keyFile: "指尖像素城/app/cocos-js/cc.1f122.js",
    curEndianInit: "this.$curEndian=!0",
    note: "true 作为 DataView 的 littleEndian 参数 => 真实客户端为小端",
  },
};

const EMPTY = new Uint8Array(0);

/** 与 CCByte.encodeByKey(key, front, back) 一致。就地修改 buf。 */
export function xorByKey(buf, key, front, back) {
  const len = buf.length;
  if (len <= 0) return buf;
  const k = key & 0xff;
  if (front <= 0 && back <= 0) {
    for (let i = 0; i < len; i++) buf[i] ^= k;
    return buf;
  }
  let c = 0;
  if (front > 0) {
    c = Math.min(front, len);
    for (let i = 0; i < c; i++) buf[i] ^= k;
  }
  if (back > 0) {
    let h = len - c;
    if (h > 0) {
      if (h > back) h = back;
      for (let i = len - h; i < len; i++) buf[i] ^= k;
    }
  }
  return buf;
}

class Writer {
  constructor(le, cap = 128) {
    this.le = le;
    this.b = new Uint8Array(cap);
    this.w = 0;
  }
  ensure(n) {
    if (this.w + n <= this.b.length) return;
    let cap = this.b.length || 64;
    while (cap < this.w + n) cap *= 2;
    const nb = new Uint8Array(cap);
    nb.set(this.b.subarray(0, this.w));
    this.b = nb;
  }
  dv() { return new DataView(this.b.buffer); }
  u8(v) { this.ensure(1); this.b[this.w++] = v & 0xff; }
  i8(v) { this.ensure(1); this.dv().setInt8(this.w, v); this.w += 1; }
  u16(v) { this.ensure(2); this.dv().setUint16(this.w, v, this.le); this.w += 2; }
  i16(v) { this.ensure(2); this.dv().setInt16(this.w, v, this.le); this.w += 2; }
  u32(v) { this.ensure(4); this.dv().setUint32(this.w, v >>> 0, this.le); this.w += 4; }
  i32(v) { this.ensure(4); this.dv().setInt32(this.w, v | 0, this.le); this.w += 4; }
  bytes(a) {
    if (!a || a.length === 0) return;
    this.ensure(a.length);
    this.b.set(a, this.w);
    this.w += a.length;
  }
  utf(s) {
    const bytes = Buffer.from(String(s), "utf8");
    this.u16(bytes.length);
    this.bytes(bytes);
  }
  out() { return this.b.slice(0, this.w); }
}

class Reader {
  constructor(bytes, le) {
    this.b = bytes;
    this.r = 0;
    this.le = le;
  }
  need(n) {
    if (this.r + n > this.b.length) {
      throw new RangeError(`truncated: need ${n} at ${this.r}, have ${this.b.length - this.r}`);
    }
  }
  u8() { this.need(1); return this.b[this.r++]; }
  i8() { this.need(1); const v = new DataView(this.b.buffer, this.b.byteOffset, this.b.byteLength).getInt8(this.r); this.r++; return v; }
  u16() { this.need(2); const v = new DataView(this.b.buffer, this.b.byteOffset, this.b.byteLength).getUint16(this.r, this.le); this.r += 2; return v; }
  i16() { this.need(2); const v = new DataView(this.b.buffer, this.b.byteOffset, this.b.byteLength).getInt16(this.r, this.le); this.r += 2; return v; }
  u32() { this.need(4); const v = new DataView(this.b.buffer, this.b.byteOffset, this.b.byteLength).getUint32(this.r, this.le); this.r += 4; return v; }
  i32() { this.need(4); const v = new DataView(this.b.buffer, this.b.byteOffset, this.b.byteLength).getInt32(this.r, this.le); this.r += 4; return v; }
  utf() {
    const n = this.u16();
    this.need(n);
    const s = Buffer.from(this.b.subarray(this.r, this.r + n)).toString("utf8");
    this.r += n;
    return s;
  }
}

/**
 * 客户端 compress 的 int64 取值规则 CH(str)：
 *   String(v).split("~") 只有正好两段时取 [h,l]，否则 h=l=0。
 * compress 再 setUInt(l), setInt(h)。因此 number 会被写成 0~0 —— 这正是
 * 真实客户端要求服务端下发 "h~l" 字符串的原因。
 */
export function splitInt64(value) {
  let h = 0;
  let l = 0;
  if (value !== null && value !== undefined) {
    const s = String(value);
    const parts = s.split("~");
    if (parts.length === 2) {
      const hh = parseInt(parts[0], 10);
      const ll = parseInt(parts[1], 10);
      if (Number.isFinite(hh)) h = hh;
      if (Number.isFinite(ll)) l = ll;
    }
  }
  return { h, l };
}

function encodeInto(fields, obj, w) {
  if (fields.length === 0) return; // compress 对空表直接 true，不读 obj
  if (obj === null || obj === undefined) throw new TypeError("compress failed: null message");
  for (const f of fields) {
    const v = obj[f.name];
    if (v === null || v === undefined) throw new Error(`compress failed: missing field ${f.name}`);
    switch (f.type) {
      case "int8": w.i8(v); break;
      case "uint8": w.u8(v); break;
      case "int16": w.i16(v); break;
      case "uint16": w.u16(v); break;
      case "int32": w.i32(v); break;
      case "uint32": w.u32(v); break;
      case "string": w.utf(v); break;
      case "int64": {
        const { h, l } = splitInt64(v);
        w.u32(l);
        w.i32(h);
        break;
      }
      case "array": {
        if (!Array.isArray(v)) throw new TypeError(`compress failed: ${f.name} not array`);
        if (v.length === 0) { w.u16(0); break; }
        w.i16(v.length);
        for (const item of v) encodeInto(f.fields || [], item, w);
        break;
      }
      default:
        throw new Error(`unknown field type ${f.type}`);
    }
  }
}

function decodeInto(fields, r) {
  const o = {};
  for (const f of fields) {
    switch (f.type) {
      case "int8": o[f.name] = r.i8(); break;
      case "uint8": o[f.name] = r.u8(); break;
      case "int16": o[f.name] = r.i16(); break;
      case "uint16": o[f.name] = r.u16(); break;
      case "int32": o[f.name] = r.i32(); break;
      case "uint32": o[f.name] = r.u32(); break;
      case "string": o[f.name] = r.utf(); break;
      case "int64": {
        const lo = r.u32();
        const hi = r.i32();
        o[f.name] = `${hi}~${lo}`; // EH()
        break;
      }
      case "array": {
        const h = r.i16();
        const arr = [];
        if (h > 0) for (let i = 0; i < h; i++) arr.push(decodeInto(f.fields || [], r));
        o[f.name] = arr;
        break;
      }
      default:
        throw new Error(`unknown field type ${f.type}`);
    }
  }
  return o;
}

export function encodeFields(fields, obj, le = true) {
  const w = new Writer(le);
  encodeInto(fields, obj, w);
  return w.out();
}

/** 严格解码：除客户端 decompress 的读法外，额外要求恰好读完（无多余字节）。 */
export function decodeFields(fields, bytes, le = true) {
  const r = new Reader(bytes, le);
  const o = decodeInto(fields, r);
  if (r.r !== bytes.length) {
    throw new Error(`trailing bytes: consumed ${r.r} of ${bytes.length}`);
  }
  return o;
}

/** 真实客户端 checkDatas 的读取行为；返回是否完整、totalLen/id 等，不抛。 */
export function clientReadHeader(buf, key, le = true) {
  if (buf.length < 4) return { complete: false, need: 4 };
  // 真实客户端对 4 个字节逐字节 XOR key，再按端序读（decryptByte(key,4)）。
  const h = buf.slice(0, 4);
  for (let i = 0; i < 4; i++) h[i] ^= key & 0xff;
  const totalLen2 = new DataView(h.buffer).getUint32(0, le);
  if (totalLen2 > buf.length - 4) return { complete: false, wait: true, totalLen: totalLen2 };
  if (buf.length < 6) return { complete: false, need: 6 };
  const idb = buf.slice(4, 6);
  for (let i = 0; i < 2; i++) idb[i] ^= key & 0xff;
  const id = new DataView(idb.buffer).getUint16(0, le);
  return { complete: true, totalLen: totalLen2, id };
}

/**
 * 真实客户端 checkDatas 等价解析：返回 {status, id, codecBytes, rawTotalLen}
 * status: 'wait' (长度不够/被当作不完整帧) | 'ok' | 'bad'
 */
export function parseServerFrameClient(frame, key, le = true) {
  if (frame.length < 6) return { status: "wait", reason: "<6 bytes" };
  const head = frame.slice(0, 6);
  for (let i = 0; i < 4; i++) head[i] ^= key & 0xff;
  const totalLen = new DataView(head.buffer, 0, 4).getUint32(0, le);
  if (totalLen > frame.length - 4) {
    return { status: "wait", rawTotalLen: totalLen, reason: "totalLen > remaining" };
  }
  for (let i = 4; i < 6; i++) head[i] ^= key & 0xff;
  const id = new DataView(head.buffer, 4, 2).getUint16(0, le);
  let n = totalLen - 2;
  if (n < 0) n = 0;
  if (n > frame.length - 6) return { status: "bad", rawTotalLen: totalLen, id, reason: "payload beyond frame" };
  const payload = frame.slice(6, 6 + n);
  xorByKey(payload, key, 26, 32);
  return { status: "ok", rawTotalLen: totalLen, id, codecBytes: payload };
}

/** 客户端 outDatas 的 C→S 帧（totalLen=3+codecLen，含 seq，整帧 XOR(32,32)）。 */
export function buildCSFrame(id, codec, key, seq, le = true) {
  if (!Number.isInteger(id) || id < 0 || id > 0xffff) throw new RangeError("bad id");
  if (!Number.isInteger(seq) || seq < 0 || seq > 0xff) throw new RangeError("bad seq");
  const codecBytes = codec ?? EMPTY;
  const f = new Uint8Array(7 + codecBytes.length);
  const dv = new DataView(f.buffer);
  dv.setUint32(0, 3 + codecBytes.length, le);
  dv.setUint16(4, id, le);
  dv.setUint8(6, seq);
  f.set(codecBytes, 7);
  xorByKey(f, key, 32, 32);
  return f;
}

/** S→C 帧（服务端视角，payload 无内层 id）：[2+codecLen][id][codec]，整帧 XOR(32,32)。 */
export function buildSCFrame(id, codec, key, le = true) {
  const codecBytes = codec ?? EMPTY;
  const f = new Uint8Array(6 + codecBytes.length);
  const dv = new DataView(f.buffer);
  dv.setUint32(0, 2 + codecBytes.length, le);
  dv.setUint16(4, id, le);
  f.set(codecBytes, 6);
  xorByKey(f, key, 32, 32);
  return f;
}

export function hex(buf) {
  return Buffer.from(buf).toString("hex");
}

export function fromHex(s) {
  return new Uint8Array(Buffer.from(s, "hex"));
}

/** 确定性伪随机（用于可复现的 batch 选协议）。 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rand() {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 按 c1tos2 schema 构造合法值（数组给空数组；避免任何 handler 假设崩溃）。 */
export function makeValue(field, rand) {
  switch (field.type) {
    case "int8": return 1;
    case "uint8": return 1;
    case "int16": return 1;
    case "uint16": return 1;
    case "int32": return 1;
    case "uint32": return 1;
    case "int64": {
      const n = 1 + Math.floor(rand() * 100000);
      return `0~${n}`;
    }
    case "string": return `v${Math.floor(rand() * 1000)}`;
    case "array": return [];
    default: throw new Error("unknown type " + field.type);
  }
}

export function makeMessage(fields, rand) {
  const obj = {};
  for (const f of fields) obj[f.name] = makeValue(f, rand);
  return obj;
}
