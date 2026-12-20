// 帧格式测试（W01 codec，按 2026-12-20 真实客户端源码裁决）。
// 真实客户端 cc.1f122.js：CCByte 构造 `this.$curEndian=!0` 并直接作为
// DataView littleEndian 参数 → 帧头 totalLen/id 与所有整数字段都是小端。
import test from "node:test";
import assert from "node:assert/strict";
import {
  USE_KEY,
  USE_IDX,
  INITIAL_KEY,
  loadProtocol,
  encodeFields,
  buildCSFrame,
  parseCSFrame,
  buildSCFrame,
  parseSCFrame,
  xorEdge,
} from "../../src/codec/index.js";
import {
  buildCS as oldBuildCS,
  parseCS as oldParseCS,
  buildSC as oldBuildSC,
  parseSC as oldParseSC,
} from "../../../integration/verify-dsh/frame_sim.mjs";
import { PROTO_PATH, patternBytes, plainCSFrame, plainSCFrame } from "./helpers.mjs";

const VECTOR_LENGTHS = [0, 1, 2, 6, 28, 30, 40, 64, 100];
// 额外覆盖 32/64 字节边界附近
const BOUNDARY_LENGTHS = [7, 25, 26, 27, 31, 32, 33, 56, 57, 58, 59, 63, 64, 65, 94];

/** 按规格独立计算 XOR 掩码：前 min(front,len)，再剩余部分末尾 min(back,rest)。 */
function xorMask(len, key, front, back) {
  const mask = new Uint8Array(len);
  const o = key & 0xff;
  const c = Math.min(front, len);
  for (let i = 0; i < c; i++) mask[i] ^= o;
  const rest = len - c;
  const h = Math.min(back, rest);
  for (let i = len - h; i < len; i++) mask[i] ^= o;
  return mask;
}

function applyMask(bytes, key, front, back) {
  const out = bytes.slice();
  const mask = xorMask(out.length, key, front, back);
  for (let i = 0; i < out.length; i++) out[i] ^= mask[i];
  return out;
}

/** 按真实客户端 outDatas 写出 C→S 帧（独立于 codec 的 buildCSFrame 实现）。 */
function clientBuildCS(id, codec, key, seq) {
  const f = new Uint8Array(7 + codec.length);
  const dv = new DataView(f.buffer);
  dv.setUint32(0, 3 + codec.length, true);
  dv.setUint16(4, id, true);
  dv.setUint8(6, seq);
  f.set(codec, 7);
  return applyMask(f, key, 32, 32);
}

/** 按真实客户端 checkDatas 解 S→C 帧：头部临时 XOR，codec 再应用 (26,32)。 */
function clientDecodeSC(frame, key) {
  const o = key & 0xff;
  const totalLen = (
    (frame[0] ^ o) |
    ((frame[1] ^ o) << 8) |
    ((frame[2] ^ o) << 16) |
    ((frame[3] ^ o) << 24)
  ) >>> 0;
  const id = (frame[4] ^ o) | ((frame[5] ^ o) << 8);
  const n = Math.max(0, totalLen - 2);
  const payload = frame.slice(6, 6 + n);
  const codec = applyMask(payload, key, 26, 32);
  return { id, codec };
}

test("C→S 向量：与客户端 outDatas 规则逐字节一致，自解往返", () => {
  for (const L of [...VECTOR_LENGTHS, ...BOUNDARY_LENGTHS]) {
    const codec = patternBytes(L);
    for (const seq of [0, 39, 127]) {
      const ours = buildCSFrame(10000, codec, USE_KEY, seq);
      const ref = clientBuildCS(10000, codec, USE_KEY, seq);
      assert.deepEqual([...ours], [...ref], `C->S wire L=${L} seq=${seq}`);

      // 独立 XOR 掩码核对
      const plain = plainCSFrame(10000, codec);
      plain[6] = seq;
      const expected = applyMask(plain, USE_KEY, 32, 32);
      assert.deepEqual([...ours], [...expected], `C->S mask L=${L} seq=${seq}`);

      const parsed = parseCSFrame(ours, USE_KEY);
      assert.ok(parsed, `parse L=${L} seq=${seq}`);
      assert.equal(parsed.id, 10000);
      assert.equal(parsed.seq, seq);
      assert.deepEqual([...parsed.payload], [...codec]);
      assert.deepEqual(Object.keys(parsed).sort(), ["id", "payload", "seq"]);
    }
  }
});

test("S→C 向量：无内层 id；与客户端 checkDatas 等价，自解往返", () => {
  for (const L of [...VECTOR_LENGTHS, ...BOUNDARY_LENGTHS]) {
    const codec = patternBytes(L);
    const frame = buildSCFrame(10006, codec, USE_KEY);

    // 帧长度 = 6 + codecLen，totalLen = 2 + codecLen
    assert.equal(frame.length, 6 + L);
    const parsed = parseSCFrame(frame, USE_KEY);
    assert.ok(parsed, `parse L=${L}`);
    assert.equal(parsed.id, 10006);
    assert.deepEqual([...parsed.codec], [...codec]);
    assert.deepEqual(Object.keys(parsed).sort(), ["codec", "id"]);

    // 客户端 checkDatas：头部临时 XOR + payload (26,32)
    const client = clientDecodeSC(frame, USE_KEY);
    assert.equal(client.id, 10006);
    assert.deepEqual([...client.codec], [...codec], `client decode L=${L}`);

    // 独立掩码核对
    const plain = plainSCFrame(10006, codec);
    const expected = applyMask(plain, USE_KEY, 32, 32);
    assert.deepEqual([...frame], [...expected], `S->C mask L=${L}`);
  }
});

test("小帧全帧 XOR 一次（不是两次抵消）；长帧中间保持明文", () => {
  // 小帧：codec L=0 → C→S 7 字节，S→C 6 字节
  for (const L of [0, 1, 2, 6, 28, 30, 40]) {
    const codec = patternBytes(L);
    const plainCS = plainCSFrame(12345, codec);
    const wireCS = buildCSFrame(12345, codec, USE_KEY, 0);
    for (let i = 0; i < wireCS.length; i++) {
      assert.equal(wireCS[i], plainCS[i] ^ USE_KEY, `C->S small-frame byte ${i} L=${L}`);
    }
    const plainSC = plainSCFrame(12345, codec);
    const wireSC = buildSCFrame(12345, codec, USE_KEY);
    for (let i = 0; i < wireSC.length; i++) {
      assert.equal(wireSC[i], plainSC[i] ^ USE_KEY, `S->C small-frame byte ${i} L=${L}`);
    }
  }

  // 长帧：C→S codec L=100 → 帧长 107，前 32 + 剩余末尾 32；中间 32..74 明文
  {
    const L = 100;
    const codec = patternBytes(L);
    const plain = plainCSFrame(10000, codec);
    const wire = buildCSFrame(10000, codec, USE_KEY, 0);
    assert.equal(wire.length, 107);
    for (let i = 0; i < 32; i++) assert.equal(wire[i], plain[i] ^ USE_KEY, `head ${i}`);
    for (let i = 32; i <= 74; i++) assert.equal(wire[i], plain[i], `middle ${i}`);
    for (let i = 75; i < wire.length; i++) assert.equal(wire[i], plain[i] ^ USE_KEY, `tail ${i}`);
  }

  // 长帧：S→C codec L=100 → 帧长 106，中间 32..73 明文
  {
    const L = 100;
    const codec = patternBytes(L);
    const plain = plainSCFrame(10006, codec);
    const wire = buildSCFrame(10006, codec, USE_KEY);
    assert.equal(wire.length, 106);
    for (let i = 0; i < 32; i++) assert.equal(wire[i], plain[i] ^ USE_KEY, `head ${i}`);
    for (let i = 32; i <= 73; i++) assert.equal(wire[i], plain[i], `middle ${i}`);
    for (let i = 74; i < wire.length; i++) assert.equal(wire[i], plain[i] ^ USE_KEY, `tail ${i}`);
  }
});

test("10006 首包 key=1：totalLen=4、id、codec=[39,22]，之后 key=22", () => {
  assert.equal(INITIAL_KEY, 1);
  assert.equal(USE_KEY, 22);
  assert.equal(USE_IDX, 39);

  const protocol = loadProtocol(PROTO_PATH);
  const fields = protocol.s1toc2.get(10006);
  assert.deepEqual(fields, [
    { name: "s2e3q", type: "uint8" },
    { name: "k2e3y", type: "uint8" },
  ]);
  const codec = encodeFields(fields, { s2e3q: USE_IDX, k2e3y: USE_KEY });
  assert.deepEqual([...codec], [39, 22]);

  const frame = buildSCFrame(10006, codec, INITIAL_KEY);
  // 明文(LE): 04 00 00 00 | 16 27 | 27 16；key=1 后
  assert.deepEqual([...frame], [0x05, 0x01, 0x01, 0x01, 0x17, 0x26, 0x26, 0x17]);
  assert.equal(Buffer.from(frame).toString("hex"), "0501010117262617");
  assert.deepEqual(parseSCFrame(frame, INITIAL_KEY), { id: 10006, codec: Uint8Array.from([39, 22]) });

  // 之后的帧用 key=22；用错误 key（1）读 key=22 的常规帧长度非法
  const after = buildSCFrame(10002, encodeFields([{ name: "t2i3me", type: "uint32" }], { t2i3me: 123 }), USE_KEY);
  assert.deepEqual(parseSCFrame(after, USE_KEY), {
    id: 10002,
    codec: encodeFields([{ name: "t2i3me", type: "uint32" }], { t2i3me: 123 }),
  });
  assert.equal(parseSCFrame(after, INITIAL_KEY), null);
});

test("seq 默认 0、取值 u8；key 参数与 seq 不影响帧自解", () => {
  const codec = patternBytes(12);
  assert.deepEqual([...buildCSFrame(10002, codec)], [...buildCSFrame(10002, codec, USE_KEY, 0)]);
  assert.equal(parseCSFrame(buildCSFrame(10002, codec), USE_KEY).seq, 0);
  assert.equal(parseCSFrame(buildCSFrame(10002, codec, USE_KEY, 39), USE_KEY).seq, 39);
  assert.equal(parseCSFrame(buildCSFrame(10002, codec, USE_KEY, 255), USE_KEY).seq, 255);
  assert.throws(() => buildCSFrame(10002, codec, USE_KEY, 256), /seq/);
  assert.throws(() => buildCSFrame(10002, codec, USE_KEY, -1), /seq/);
  assert.throws(() => buildCSFrame(10002, codec, USE_KEY, 1.5), /seq/);
  assert.throws(() => buildCSFrame(65536, codec), /id/);
  assert.throws(() => buildSCFrame(-1, codec), /id/);

  // 自定义 key（如 1）往返，默认参数确实是 22
  const f1 = buildCSFrame(10000, codec, INITIAL_KEY, 39);
  const r1 = parseCSFrame(f1, INITIAL_KEY);
  assert.deepEqual(r1, { id: 10000, seq: 39, payload: codec });
  assert.deepEqual(parseCSFrame(f1, USE_KEY), null); // 用错 key 解不开长度
});

test("parseCSFrame 长度非法返回 null 且不抛；之后有效帧可恢复解析", () => {
  const validCodec = patternBytes(5);
  const valid = buildCSFrame(10002, validCodec, USE_KEY, 39);
  const badCases = [];

  // 过短（0..6 字节）
  for (let n = 0; n < 7; n++) badCases.push(new Uint8Array(n));

  const rawCS = (totalLen, id, seq, payload, key = USE_KEY) => {
    const f = new Uint8Array(7 + payload.length);
    const dv = new DataView(f.buffer);
    dv.setUint32(0, totalLen, true);
    dv.setUint16(4, id, true);
    dv.setUint8(6, seq);
    f.set(payload, 7);
    return applyMask(f, key, 32, 32);
  };
  // totalLen < 3
  badCases.push(rawCS(0, 10002, 39, []));
  badCases.push(rawCS(1, 10002, 39, []));
  badCases.push(rawCS(2, 10002, 39, []));
  // totalLen 声称的 payload 超出帧尾
  badCases.push(rawCS(3 + 5 + 1, 10002, 39, new Uint8Array(5)));
  badCases.push(rawCS(3 + 100, 10002, 39, new Uint8Array(5)));
  badCases.push(rawCS(0xffffffff, 10002, 39, new Uint8Array(5)));
  // 截断真实帧
  badCases.push(valid.slice(0, valid.length - 1));
  badCases.push(valid.slice(0, 3));

  for (const bad of badCases) {
    let r;
    assert.doesNotThrow(() => { r = parseCSFrame(bad, USE_KEY); });
    assert.equal(r, null);
  }

  // 恢复：异常帧后仍可解析有效帧
  assert.equal(parseCSFrame(badCases[badCases.length - 1], USE_KEY), null);
  assert.deepEqual(parseCSFrame(valid, USE_KEY), { id: 10002, seq: 39, payload: validCodec });

  // 帧尾多余字节被忽略（按 totalLen 取 payload）
  const withTail = new Uint8Array(valid.length + 3);
  withTail.set(valid, 0);
  withTail.set([0xaa, 0xbb, 0xcc], valid.length);
  assert.deepEqual(parseCSFrame(withTail, USE_KEY), { id: 10002, seq: 39, payload: validCodec });

  // 恰好 totalLen=3（空 payload）合法
  const empty = rawCS(3, 10006, 39, []);
  assert.deepEqual(parseCSFrame(empty, USE_KEY), { id: 10006, seq: 39, payload: new Uint8Array(0) });

  // 不修改输入
  const before = valid.slice();
  parseCSFrame(valid, USE_KEY);
  assert.deepEqual([...valid], [...before]);
});

test("parseSCFrame 长度非法返回 null；不做内层 id", () => {
  const validCodec = patternBytes(5);
  const valid = buildSCFrame(10006, validCodec, USE_KEY);
  const bad = [];
  for (let n = 0; n < 6; n++) bad.push(new Uint8Array(n));

  const rawSC = (totalLen, id, payload, key = USE_KEY) => {
    const f = new Uint8Array(6 + payload.length);
    const dv = new DataView(f.buffer);
    dv.setUint32(0, totalLen, true);
    dv.setUint16(4, id, true);
    f.set(payload, 6);
    return applyMask(f, key, 32, 32);
  };
  bad.push(rawSC(0, 10006, []));
  bad.push(rawSC(1, 10006, []));
  bad.push(rawSC(2 + 5 + 1, 10006, new Uint8Array(5)));
  bad.push(rawSC(0xffffffff, 10006, new Uint8Array(5)));
  bad.push(valid.slice(0, valid.length - 1));

  for (const f of bad) {
    let r;
    assert.doesNotThrow(() => { r = parseSCFrame(f, USE_KEY); });
    assert.equal(r, null);
  }

  // totalLen=2、空 codec 合法
  assert.deepEqual(parseSCFrame(rawSC(2, 10002, []), USE_KEY), { id: 10002, codec: new Uint8Array(0) });
  assert.deepEqual(parseSCFrame(valid, USE_KEY), { id: 10006, codec: validCodec });
});

test("记录：旧 frame_sim.mjs 与真实客户端格式的冲突（只作对照，不作判定）", (t) => {
  const codec = patternBytes(2);
  const id = 10000;

  // 旧 frame_sim：BE + 旧帧布局。旧 C→S buildCS 把“整帧前 32”和“整帧末 32”各 XOR 一次；
  // 帧长 8 时两段完全重叠 → 实际是明文。真实客户端/本 codec 是全帧 XOR 一次。
  const oldCS = oldBuildCS(id, codec, USE_KEY);
  const isLegacyFrameSim = oldCS.length === 6 + codec.length && oldCS[0] === 0 && oldCS[1] === 0;
  if (!isLegacyFrameSim) {
    // 若 integration/verify-dsh/frame_sim.mjs 日后被更新为真实格式，本对照自动跳过。
    t.skip("frame_sim.mjs 已不是旧格式实现，跳过历史差异对照");
    return;
  }
  const newCS = buildCSFrame(id, codec, USE_KEY, 0);
  const plainCS = plainCSFrame(id, codec);
  const oldPlain = new Uint8Array(6 + codec.length);
  {
    const dv = new DataView(oldPlain.buffer);
    dv.setUint32(0, 2 + codec.length, false);
    dv.setUint16(4, id, false);
    oldPlain.set(codec, 6);
  }
  assert.deepEqual([...oldCS], [...oldPlain]); // 旧实现小帧不加 XOR（旧格式帧长 8）
  assert.notDeepEqual([...oldCS], [...newCS]);
  assert.equal(newCS[0], plainCS[0] ^ USE_KEY);
  // 旧 parseCS 与真实格式互不通：把本 codec 的帧交给旧 parse 会报长度错或解错
  assert.throws(() => oldParseCS(newCS, USE_KEY));

  // 旧 S→C：payload 多写内层 id、totalLen 多 2，且旧 parseSC 会剥掉前两字节；
  // 真实客户端 checkDatas 不剥，直接按字段表解，因此旧格式字段整体错位。
  const oldSC = oldBuildSC(10006, codec, USE_KEY);
  const newSC = buildSCFrame(10006, codec, USE_KEY);
  assert.equal(oldSC.length, newSC.length + 2);
  const oldRestored = applyMask(oldSC, USE_KEY, 32, 32);
  const newRestored = applyMask(newSC, USE_KEY, 32, 32);
  assert.equal(new DataView(oldRestored.buffer).getUint32(0, false), 2 + 2 + codec.length); // 旧 BE totalLen
  assert.equal(new DataView(newRestored.buffer).getUint32(0, true), 2 + codec.length); // 新 LE totalLen
  assert.deepEqual(parseSCFrame(newSC, USE_KEY), { id: 10006, codec });
  // 旧 parseSC 同时假设 BE + 内层 id：对新格式（LE、无内层 id）连 totalLen 都读错。
  assert.throws(() => oldParseSC(newSC, USE_KEY));
  // 旧实现自身自洽（旧格式帧 oldSC 仍可被旧 parseSC 解开），说明差异来自格式而非随机。
  const oldSelf = oldParseSC(oldSC, USE_KEY);
  assert.equal(oldSelf.id, 10006);
  assert.equal(oldSelf.inner, 10006);
  assert.deepEqual([...oldSelf.codec], [...codec]);
});
