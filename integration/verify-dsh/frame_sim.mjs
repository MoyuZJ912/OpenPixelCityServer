// DSH 复核：帧格式数值对拍（2026-12-20 修订：以真实客户端 cc.1f122.js 源码为准）
// 运行：node frame_sim.mjs
// 源码依据（指尖像素城/app/cocos-js/cc.1f122.js）：
//   - CCByte 构造器 `this.$curEndian=!0` 并作为 DataView 的 littleEndian 参数 → 所有定长整数/长度小端
//   - GNetWork.outDatas：C→S = [totalLen:u32 LE = 3+codecLen][id:u16 LE][seq:u8=useIdx][codec]
//   - GNetWork.checkDatas：S→C = [totalLen:u32 LE = 2+codecLen][id:u16 LE][codec]（无内层 id）
//   - CCByte.encodeByKey(key,front,back)：先 XOR 前 min(front,len) 字节；再对剩余末尾 min(back,len-front) 字节 XOR
//   - 连接初始 $useKey=1，10006 解出 s2e3q=39,k2e3y=22 后 setUseParam → key=22, seq 从 39 起
export const USE_KEY = 22, USE_IDX = 39, INITIAL_KEY = 1;

export function xorEdge(buf, key, front = 32, back = 32) {
  const n = buf.length, o = key & 255;
  if (front <= 0 && back <= 0) { for (let i = 0; i < n; i++) buf[i] ^= o; return; }
  const c = front > 0 ? Math.min(front, n) : 0;
  for (let i = 0; i < c; i++) buf[i] ^= o;
  if (back > 0) {
    const rest = n - c, h = Math.min(back, rest);
    for (let i = n - h; i < n; i++) buf[i] ^= o;
  }
}

/** C→S 帧（客户端 outDatas 格式） */
export function buildCS(id, codec, key = USE_KEY, seq = 0) {
  const f = new Uint8Array(7 + codec.length);
  const dv = new DataView(f.buffer);
  dv.setUint32(0, 3 + codec.length, true);
  dv.setUint16(4, id, true);
  dv.setUint8(6, seq & 255);
  f.set(codec, 7);
  xorEdge(f, key, 32, 32);
  return f;
}
/** 服务端解 C→S 帧 */
export function parseCS(f, key = USE_KEY) {
  const g = f.slice();
  xorEdge(g, key, 32, 32);
  const dv = new DataView(g.buffer, g.byteOffset, g.byteLength);
  const n = dv.getUint32(0, true);
  const id = dv.getUint16(4, true);
  const seq = g[6];
  if (n < 3 || n - 3 > g.length - 7) throw new Error("len");
  return { id, seq, payload: g.slice(7, 7 + n - 3) };
}
/** S→C 帧（服务端按 checkDatas 期望编码；无内层 id） */
export function buildSC(id, codec, key = USE_KEY) {
  const f = new Uint8Array(6 + codec.length);
  const dv = new DataView(f.buffer);
  dv.setUint32(0, 2 + codec.length, true);
  dv.setUint16(4, id, true);
  f.set(codec, 6);
  xorEdge(f, key, 32, 32);
  return f;
}
/** 模拟客户端 checkDatas 解 S→C 帧（整帧还原后 codec 即明文） */
export function parseSC(f, key = USE_KEY) {
  const g = f.slice();
  xorEdge(g, key, 32, 32);
  const dv = new DataView(g.buffer, g.byteOffset, g.byteLength);
  const n = dv.getUint32(0, true), id = dv.getUint16(4, true);
  if (n < 2 || n - 2 > g.length - 6) throw new Error("len");
  return { id, codec: g.slice(6, 6 + n - 2) };
}

if (process.argv[1]?.endsWith("frame_sim.mjs")) {
  let ok = true;
  for (const L of [0, 1, 2, 6, 28, 30, 40, 64, 100]) {
    const p = new Uint8Array(L); for (let i = 0; i < L; i++) p[i] = (i * 7 + 3) & 255;
    const cs = parseCS(buildCS(10000, p, USE_KEY, USE_IDX), USE_KEY);
    const sc = parseSC(buildSC(10006, p, USE_KEY), USE_KEY);
    const a = cs.id === 10000 && cs.seq === USE_IDX && p.every((v, i) => v === cs.payload[i]);
    const b = sc.id === 10006 && p.every((v, i) => v === sc.codec[i]);
    ok = ok && a && b;
    console.log(`L=${L} CS=${a} SC=${b}`);
  }
  const s2e3q = (10006 >> 8) & 255, k2e3y = 10006 & 255;
  console.log(`10006 派生 s2e3q=${s2e3q} k2e3y=${k2e3y} (期望 39/22: ${s2e3q === USE_IDX && k2e3y === USE_KEY})`);
  // 真实客户端小端 10006 首包（key=1）：[u32 4][u16 10006][39][22]
  console.log("10006 wire (key=1):", Buffer.from(buildSC(10006, new Uint8Array([s2e3q, k2e3y]), INITIAL_KEY)).toString("hex"), "expect 0501010117262617");
  console.log(ok ? "ALL_OK" : "FAILED");
}
