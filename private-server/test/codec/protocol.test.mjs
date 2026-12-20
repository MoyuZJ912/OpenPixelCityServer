// 全协议表测试：1502 c1tos2 + 1634 s1toc2，全部字段类型随机数据 encode→decode。
import test from "node:test";
import assert from "node:assert/strict";
import {
  USE_KEY,
  loadProtocol,
  encodeFields,
  decodeFields,
  buildCSFrame,
  parseCSFrame,
  buildSCFrame,
  parseSCFrame,
} from "../../src/codec/index.js";
import { PROTO_PATH, mulberry32, makeRandomObject } from "./helpers.mjs";

test("loadProtocol：1502/1634 条、Map<number>、raw 保留、接受已解析对象", () => {
  const protocol = loadProtocol(PROTO_PATH);
  assert.ok(protocol.c1tos2 instanceof Map);
  assert.ok(protocol.s1toc2 instanceof Map);
  assert.equal(protocol.c1tos2.size, 1502);
  assert.equal(protocol.s1toc2.size, 1634);
  assert.ok(protocol.raw && protocol.raw.c1tos2 && protocol.raw.s1toc2);

  for (const map of [protocol.c1tos2, protocol.s1toc2]) {
    for (const [id, fields] of map) {
      assert.equal(typeof id, "number");
      assert.ok(Number.isInteger(id) && id >= 0 && id <= 0xffff);
      assert.ok(Array.isArray(fields));
    }
  }
  // 关键协议存在且字段顺序一致
  assert.deepEqual(protocol.c1tos2.get(10000).map((f) => f.name), [
    "p2l3atform",
    "s2e3rver_id",
    "a2c3count",
    "c2h3annel",
    "t2i3mestamp",
    "t2o3ken",
    "c2l3ient_ver",
    "j2s3on",
    "c2o3okie",
  ]);
  assert.deepEqual(protocol.c1tos2.get(10002), []);
  assert.deepEqual(protocol.s1toc2.get(10006), [
    { name: "s2e3q", type: "uint8" },
    { name: "k2e3y", type: "uint8" },
  ]);
  assert.equal(protocol.c1tos2.get(999999), undefined);

  // 直接传已解析对象也可以（路径与对象两种入口）
  const again = loadProtocol(protocol.raw);
  assert.equal(again.c1tos2.size, 1502);
  assert.equal(again.s1toc2.size, 1634);
});

test("全表 1502+1634：随机数据 encode→decode 相等，帧 build→parse 往返", () => {
  const protocol = loadProtocol(PROTO_PATH);
  const rng = mulberry32(0x5eedc0de);
  let protocolCount = 0;
  let fieldCount = 0;
  let encodedBytes = 0;
  let nonEmpty = 0;

  const groups = [
    ["c1tos2", protocol.c1tos2],
    ["s1toc2", protocol.s1toc2],
  ];

  for (const [groupName, map] of groups) {
    let index = 0;
    for (const [id, fields] of map) {
      const obj = makeRandomObject(fields, rng);
      const encoded = encodeFields(fields, obj);
      const decoded = decodeFields(fields, encoded);
      assert.deepStrictEqual(decoded, obj, `${groupName} ${id} encode→decode`);
      if (fields.length > 0) nonEmpty++;
      protocolCount++;
      fieldCount += fields.length;
      encodedBytes += encoded.length;

      // C→S 帧往返（含 seq 字段）
      const seq = (id + index) & 0x7f;
      const csFrame = buildCSFrame(id, encoded, USE_KEY, seq);
      const csParsed = parseCSFrame(csFrame, USE_KEY);
      assert.ok(csParsed, `${groupName} ${id} parseCSFrame`);
      assert.equal(csParsed.id, id, `${groupName} ${id} CS id`);
      assert.equal(csParsed.seq, seq, `${groupName} ${id} CS seq`);
      assert.deepEqual([...csParsed.payload], [...encoded], `${groupName} ${id} CS payload`);

      // S→C 帧往返（无内层 id）
      const scFrame = buildSCFrame(id, encoded, USE_KEY);
      const scParsed = parseSCFrame(scFrame, USE_KEY);
      assert.ok(scParsed, `${groupName} ${id} parseSCFrame`);
      assert.equal(scParsed.id, id, `${groupName} ${id} SC id`);
      assert.deepEqual([...scParsed.codec], [...encoded], `${groupName} ${id} SC codec`);
      index++;
    }
  }

  assert.equal(protocolCount, 1502 + 1634);
  assert.equal(protocol.c1tos2.size + protocol.s1toc2.size, 3136);
  assert.ok(nonEmpty > 2000, `non-empty protocols: ${nonEmpty}`);
  assert.ok(fieldCount > 7000, `top-level field defs: ${fieldCount}`);
  assert.ok(encodedBytes > 0);
});
