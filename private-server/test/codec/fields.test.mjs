// 字段级编解码测试（W01 codec）。
// 依据真实客户端 <game-root>/app/cocos-js/cc.1f122.js：
// CCByte 构造里 `this.$curEndian=!0`，而 DataView 的 get/set 都把它直接作为
// littleEndian 参数（true=小端），所以所有整数字段与 string/array 长度前缀
// 都是小端；下文的 LE 期望向量即来自这条源码事实（CONTRACTS §1 旧描述写反）。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  USE_KEY,
  USE_IDX,
  INITIAL_KEY,
  xorEdge,
  encodeFields,
  decodeFields,
  encodeMessage,
  decodeMessage,
} from "../../src/codec/index.js";
import { GAME_ROOT } from "./helpers.mjs";

const CLIENT_CC = path.join(GAME_ROOT, "app", "cocos-js", "cc.1f122.js");

test("导出常量与函数别名符合 §2.1", () => {
  assert.equal(USE_KEY, 22);
  assert.equal(USE_IDX, 39);
  assert.equal(INITIAL_KEY, 1);
  assert.equal(typeof xorEdge, "function");
  assert.equal(typeof encodeFields, "function");
  assert.equal(typeof decodeFields, "function");
  assert.equal(encodeMessage, encodeFields);
  assert.equal(decodeMessage, decodeFields);
});

test("与真实客户端源码一致：CCByte.$curEndian=!0 → DataView littleEndian=true（小端）", () => {
  const src = fs.readFileSync(CLIENT_CC, "utf8");
  // 初始化
  assert.ok(src.includes("this.$curEndian=!0"), "CCByte 构造应初始化 $curEndian=!0");
  // 整数字段读写都显式传 $curEndian（true → 小端）
  for (const needle of [
    "this.$useView.getUint16(this.$rpos,this.$curEndian)",
    "this.$useView.getInt16(this.$rpos,this.$curEndian)",
    "this.$useView.getUint32(this.$rpos,this.$curEndian)",
    "this.$useView.getInt32(this.$rpos,this.$curEndian)",
    "this.$useView.setUint16(this.$wpos,t,this.$curEndian)",
    "this.$useView.setInt16(this.$wpos,t,this.$curEndian)",
    "this.$useView.setUint32(this.$wpos,t,this.$curEndian)",
    "this.$useView.setInt32(this.$wpos,t,this.$curEndian)",
  ]) {
    assert.ok(src.includes(needle), `客户端源码应包含 ${needle}`);
  }
  // string 长度前缀走 setUint16(..., $curEndian)，解码走 getUShort()
  assert.ok(src.includes("this.$useView.setUint16(this.$wpos,n,this.$curEndian)"));
  assert.ok(src.includes("e.getUTF=function(){var t=this.getUShort()"));
  // string 内容仍是 UTF-8 原始字节，不受 endian 影响
  assert.ok(src.includes("this.setUint8Array(e,!1)"));
});

test("全部 9 种字段类型 encode→decode 往返", () => {
  const fields = [
    { name: "i8", type: "int8" },
    { name: "u8", type: "uint8" },
    { name: "i16", type: "int16" },
    { name: "u16", type: "uint16" },
    { name: "i32", type: "int32" },
    { name: "u32", type: "uint32" },
    { name: "str", type: "string" },
    { name: "i64", type: "int64" },
    { name: "arr", type: "array", fields: [{ name: "v", type: "uint8" }] },
  ];
  const obj = {
    i8: -128,
    u8: 255,
    i16: -32768,
    u16: 65535,
    i32: -2147483648,
    u32: 4294967295,
    str: "中文🙂empty?",
    i64: "-1~4294967295",
    arr: [{ v: 1 }, { v: 2 }, { v: 255 }],
  };
  const bytes = encodeFields(fields, obj);
  assert.ok(bytes instanceof Uint8Array);
  assert.deepEqual(decodeFields(fields, bytes), obj);
});

test("定长整数全部小端（LE）；int8/uint8/int16 等范围边界", () => {
  const fields = [
    { name: "i8", type: "int8" },
    { name: "u8", type: "uint8" },
    { name: "i16", type: "int16" },
    { name: "u16", type: "uint16" },
    { name: "i32", type: "int32" },
    { name: "u32", type: "uint32" },
  ];
  const obj = { i8: -1, u8: 0xff, i16: 0x1234, u16: 0xabcd, i32: -0x01020304, u32: 0x89abcdef };
  const bytes = encodeFields(fields, obj);
  assert.deepEqual([...bytes], [
    0xff,
    0xff,
    0x34, 0x12,
    0xcd, 0xab,
    0xfc, 0xfc, 0xfd, 0xfe,
    0xef, 0xcd, 0xab, 0x89,
  ]);
  assert.deepEqual(decodeFields(fields, bytes), obj);

  // 边界值
  const min = encodeFields(fields, { i8: -128, u8: 0, i16: -32768, u16: 0, i32: -2147483648, u32: 0 });
  assert.deepEqual([...min], [
    0x80, 0x00,
    0x00, 0x80,
    0x00, 0x00,
    0x00, 0x00, 0x00, 0x80,
    0x00, 0x00, 0x00, 0x00,
  ]);
  const max = encodeFields(fields, { i8: 127, u8: 255, i16: 32767, u16: 65535, i32: 2147483647, u32: 4294967295 });
  assert.deepEqual([...max], [
    0x7f, 0xff,
    0xff, 0x7f,
    0xff, 0xff,
    0xff, 0xff, 0xff, 0x7f,
    0xff, 0xff, 0xff, 0xff,
  ]);
});

test("string：u16 长度前缀（LE）+ UTF-8；空串与中文/emoji", () => {
  const fields = [{ name: "s", type: "string" }];
  assert.deepEqual([...encodeFields(fields, { s: "" })], [0, 0]);
  assert.deepEqual(decodeFields(fields, encodeFields(fields, { s: "" })), { s: "" });

  const zh = "中文";
  const zhBytes = encodeFields(fields, { s: zh });
  assert.deepEqual([...zhBytes], [6, 0, 0xe4, 0xb8, 0xad, 0xe6, 0x96, 0x87]);
  assert.equal(decodeFields(fields, zhBytes).s, zh);

  const emoji = "A😀";
  const emojiBytes = encodeFields(fields, { s: emoji });
  assert.deepEqual([...emojiBytes], [5, 0, 0x41, 0xf0, 0x9f, 0x98, 0x80]);
  assert.equal(decodeFields(fields, emojiBytes).s, emoji);

  // 长度前缀边界：65535 字节可编码，65536 字节抛错
  const maxStr = "a".repeat(65535);
  const maxBytes = encodeFields(fields, { s: maxStr });
  assert.equal(maxBytes.length, 2 + 65535);
  assert.equal(maxBytes[0] | (maxBytes[1] << 8), 65535); // u16 LE
  assert.equal(decodeFields(fields, maxBytes).s, maxStr);
  assert.throws(
    () => encodeFields(fields, { s: "a".repeat(65536) }),
    /exceeds u16 prefix/,
  );
});

test("int64：低 32 位字在前/高 32 位字在后（字内 LE）；number 与 h~l 都接受", () => {
  const fields = [{ name: "id", type: "int64" }];
  const cases = [
    { input: "0~0", bytes: [0, 0, 0, 0, 0, 0, 0, 0], decoded: "0~0" },
    { input: "0~12345", bytes: [0x39, 0x30, 0, 0, 0, 0, 0, 0], decoded: "0~12345" },
    { input: "1~4294967295", bytes: [0xff, 0xff, 0xff, 0xff, 1, 0, 0, 0], decoded: "1~4294967295" },
    { input: "-1~4294967295", bytes: [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], decoded: "-1~4294967295" },
    { input: "2147483647~4294967295", bytes: [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0x7f], decoded: "2147483647~4294967295" },
    { input: "-2147483648~0", bytes: [0, 0, 0, 0, 0, 0, 0, 0x80], decoded: "-2147483648~0" },
    { input: 0, bytes: [0, 0, 0, 0, 0, 0, 0, 0], decoded: "0~0" },
    { input: 12345, bytes: [0x39, 0x30, 0, 0, 0, 0, 0, 0], decoded: "0~12345" },
    { input: 4294967295, bytes: [0xff, 0xff, 0xff, 0xff, 0, 0, 0, 0], decoded: "0~4294967295" },
    { input: 4294967296, bytes: [0, 0, 0, 0, 1, 0, 0, 0], decoded: "1~0" },
    { input: -1, bytes: [0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff], decoded: "-1~4294967295" },
  ];
  for (const c of cases) {
    const encoded = encodeFields(fields, { id: c.input });
    assert.deepEqual([...encoded], c.bytes, `encode ${JSON.stringify(c.input)}`);
    assert.deepEqual(decodeFields(fields, encoded), { id: c.decoded }, `decode ${JSON.stringify(c.input)}`);
  }

  // number 与等价的 h~l 编码完全相同
  assert.deepEqual([...encodeFields(fields, { id: 12345 })], [...encodeFields(fields, { id: "0~12345" })]);

  // 非法值报错
  assert.throws(() => encodeFields(fields, { id: "abc" }), /expected number or "h~l"/);
  assert.throws(() => encodeFields(fields, { id: "1~" }), /expected "h~l" decimal string/);
  assert.throws(() => encodeFields(fields, { id: "1~2~3" }), /expected "h~l" decimal string/);
  assert.throws(() => encodeFields(fields, { id: "2147483648~0" }), /high word/);
  assert.throws(() => encodeFields(fields, { id: "0~4294967296" }), /low word/);
  assert.throws(() => encodeFields(fields, { id: 1.5 }), /finite integer/);
});

test("array：空 u16=0；非空 i16 长度（LE）；嵌套数组", () => {
  const simple = [{ name: "a", type: "array", fields: [{ name: "v", type: "uint8" }] }];
  assert.deepEqual([...encodeFields(simple, { a: [] })], [0, 0]);
  assert.deepEqual(decodeFields(simple, new Uint8Array([0, 0])), { a: [] });

  const three = encodeFields(simple, { a: [{ v: 1 }, { v: 2 }, { v: 3 }] });
  assert.deepEqual([...three], [3, 0, 1, 2, 3]);
  assert.deepEqual(decodeFields(simple, three), { a: [{ v: 1 }, { v: 2 }, { v: 3 }] });

  // 非空长度使用 i16 小端（256 → 0x0100，LE 字节序 00 01）
  const many = { a: Array.from({ length: 256 }, (_, i) => ({ v: i & 0xff })) };
  const manyBytes = encodeFields(simple, many);
  assert.equal(manyBytes[0], 0x00);
  assert.equal(manyBytes[1], 0x01);
  assert.equal(manyBytes.length, 2 + 256);
  assert.deepEqual(decodeFields(simple, manyBytes), many);

  // 长度超过 int16 上限 32767 报错（必须在写长度前检查）
  assert.throws(
    () => encodeFields(simple, { a: Array.from({ length: 32768 }, () => ({ v: 0 })) }),
    /exceeds int16 max 32767/,
  );

  // 嵌套数组（array.fields 内含 array），含空数组与空字符串
  const nested = [{
    name: "groups",
    type: "array",
    fields: [
      { name: "name", type: "string" },
      {
        name: "items",
        type: "array",
        fields: [
          { name: "slot", type: "uint16" },
          { name: "vals", type: "array", fields: [{ name: "id", type: "int64" }] },
        ],
      },
    ],
  }];
  const obj = {
    groups: [
      { name: "甲", items: [] },
      {
        name: "",
        items: [
          { slot: 65535, vals: [] },
          { slot: 0, vals: [{ id: "0~1" }, { id: "-1~4294967295" }] },
        ],
      },
    ],
  };
  const bytes = encodeFields(nested, obj);
  assert.deepEqual(decodeFields(nested, bytes), obj);
});

test("错误路径：缺字段/null/未知类型/多余字节/截断都抛错", () => {
  const one = [{ name: "x", type: "uint8" }];
  assert.throws(() => encodeFields(one, {}), /missing field: x/);
  assert.throws(() => encodeFields(one, { x: null }), /missing field: x/);
  assert.throws(() => encodeFields(one, null), /cannot encode null\/undefined/);
  assert.throws(() => encodeFields([{ name: "x", type: "nope" }], { x: 1 }), /unknown type/);
  assert.throws(() => encodeFields([{ name: "a", type: "array", fields: [] }], { a: {} }), /expected array/);
  assert.throws(
    () => encodeFields([{ name: "a", type: "array", fields: [{ name: "v", type: "uint8" }] }], { a: [null] }),
    /cannot encode null\/undefined/,
  );

  // 读完字段后多余字节必须报错
  assert.throws(() => decodeFields(one, new Uint8Array([1, 2])), /trailing bytes/);
  assert.throws(() => decodeFields([], new Uint8Array([1])), /trailing bytes/);
  assert.deepEqual(decodeFields([], new Uint8Array(0)), {});

  // 截断必须报错
  assert.throws(() => decodeFields(one, new Uint8Array(0)), /truncated/);
  assert.throws(
    () => decodeFields([{ name: "s", type: "string" }], new Uint8Array([3, 0, 0x41])),
    /truncated/,
  );

  // 空字段表编码：与客户端 compress 一致，直接成功
  assert.deepEqual([...encodeFields([], null)], []);
  assert.deepEqual([...encodeFields([], { anything: 1 })], []);
});

test("decodeFields 接受 Uint8Array / Buffer / ArrayBuffer / DataView（含 byteOffset）", () => {
  const fields = [{ name: "x", type: "uint32" }];
  const expected = { x: 0x01020304 };
  const bytes = encodeFields(fields, { x: 0x01020304 });

  assert.deepEqual(decodeFields(fields, bytes), expected);
  assert.deepEqual(decodeFields(fields, Buffer.from(bytes)), expected);
  assert.deepEqual(decodeFields(fields, bytes.buffer), expected);
  assert.deepEqual(decodeFields(fields, new DataView(bytes.buffer)), expected);

  const padded = Buffer.alloc(bytes.length + 4, 0xee);
  padded.set(bytes, 2);
  const view = padded.subarray(2, 2 + bytes.length);
  assert.deepEqual(decodeFields(fields, view), expected);
});
