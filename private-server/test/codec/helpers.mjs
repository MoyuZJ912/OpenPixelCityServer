// codec 测试公共工具（非测试文件）。
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const PROJECT_ROOT = path.resolve(HERE, "../../..");
export const GAME_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(PROJECT_ROOT, ".."));
export const PROTO_PATH = path.join(GAME_ROOT, "_meta", "xkpro.decoded.json");

/** 可复现的 PRNG（mulberry32）。 */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function rng() {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomUint32(rng) {
  return Math.floor(rng() * 4294967296) >>> 0;
}

export function randomInt32(rng) {
  const u = randomUint32(rng);
  return u >= 0x80000000 ? u - 0x100000000 : u;
}

function randomInt(rng, min, max) {
  // max-min+1 最大 2^32，double 可精确表示
  return min + Math.floor(rng() * (max - min + 1));
}

const STRING_ATOMS = ["a", "Z", "0", "中", "文", "😀", "é", " ", "~", "\n", "\t", "𝄞", "\u0000", "\uFFFD"];

function randomString(rng) {
  const n = randomInt(rng, 0, 12);
  let s = "";
  for (let i = 0; i < n; i++) s += STRING_ATOMS[Math.floor(rng() * STRING_ATOMS.length)];
  return s;
}

/** 按 xkpro 字段表生成随机对象（int64 用 "h~l" 字符串）。 */
export function makeRandomObject(fields, rng) {
  const obj = {};
  if (!fields || fields.length === 0) return obj;
  for (const f of fields) {
    switch (f.type) {
      case "int8": obj[f.name] = randomInt(rng, -128, 127); break;
      case "uint8": obj[f.name] = randomInt(rng, 0, 255); break;
      case "int16": obj[f.name] = randomInt(rng, -32768, 32767); break;
      case "uint16": obj[f.name] = randomInt(rng, 0, 65535); break;
      case "int32": obj[f.name] = randomInt32(rng); break;
      case "uint32": obj[f.name] = randomUint32(rng); break;
      case "string": obj[f.name] = randomString(rng); break;
      case "int64": {
        const hi = randomInt32(rng);
        const lo = randomUint32(rng);
        obj[f.name] = `${hi}~${lo}`;
        break;
      }
      case "array": {
        // 20% 空数组；非空 1-2 项。嵌套深度最深 6 层，规模可控。
        const empty = rng() < 0.2;
        const len = empty ? 0 : 1 + Math.floor(rng() * 2);
        const arr = [];
        for (let i = 0; i < len; i++) arr.push(makeRandomObject(f.fields, rng));
        obj[f.name] = arr;
        break;
      }
      default:
        throw new Error(`helpers: unknown field type ${f.type}`);
    }
  }
  return obj;
}

/** frame_sim 的自检向量：第 i 字节 = (i*7+3)&255。 */
export function patternBytes(length) {
  const p = new Uint8Array(length);
  for (let i = 0; i < length; i++) p[i] = (i * 7 + 3) & 255;
  return p;
}

/** C→S 明文帧（未 XOR）：[totalLen=3+len][id][seq][codec]。 */
export function plainCSFrame(id, codec) {
  const f = new Uint8Array(7 + codec.length);
  const dv = new DataView(f.buffer);
  dv.setUint32(0, 3 + codec.length, true);
  dv.setUint16(4, id, true);
  dv.setUint8(6, 0); // 默认 seq=0，需要时调用方自行覆盖
  f.set(codec, 7);
  return f;
}

/** S→C 明文帧（未 XOR）：[totalLen=2+len][id][codec]。 */
export function plainSCFrame(id, codec) {
  const f = new Uint8Array(6 + codec.length);
  const dv = new DataView(f.buffer);
  dv.setUint32(0, 2 + codec.length, true);
  dv.setUint16(4, id, true);
  f.set(codec, 6);
  return f;
}
