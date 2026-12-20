import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual } from "node:util";

import {
  BODY_XOR,
  KEY_4648,
  KEY_HIGH,
  KEY_LOW,
  UPDATED_TABLES,
  decryptConfig,
  indexBcpzdirConfigs,
  loadConfigs,
  normalizeConfigName,
  parseConfig,
} from "../../src/config/index.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const projectRoot = path.resolve(process.env.XK_ROOT || path.resolve(repoRoot, ".."));
const configDir = path.join(projectRoot, "server_root", "config");

// 整个测试文件复用一次加载（197 张表解密 + JSON.parse 约 2 秒）。
const configs = await loadConfigs(projectRoot);

test("key 4648 的 XOR 字节常量", () => {
  assert.equal(KEY_4648, 4648);
  assert.equal(KEY_LOW, 40);
  assert.equal(KEY_HIGH, 18);
  assert.deepEqual([...BODY_XOR], [40, 18]);
});

test("197/197 个 .bin 全部解密并解析为 JSON 对象/数组", async () => {
  const names = configs.names();
  assert.equal(names.length, 197);
  assert.equal(new Set(names).size, 197);

  const shapes = { object: 0, array: 0 };
  for (const name of names) {
    assert.ok(!name.endsWith(".bin"), `${name} should not include .bin`);
    assert.equal(configs.has(name), true, name);
    assert.equal(configs.source(name), "server_root", name);

    const value = configs.get(name);
    assert.ok(value !== null && typeof value === "object", `${name} must be a JSON object/array`);
    if (Array.isArray(value)) {
      shapes.array++;
    } else {
      assert.equal(Object.getPrototypeOf(value), Object.prototype, `${name} must be a plain object`);
      shapes.object++;
    }
  }
  assert.equal(shapes.object + shapes.array, 197);

  // 与 _meta 计划（来自 bc1cngamecfg 195 唯一名 + bc1cnbegincfg 2 名）核对名单。
  const plan = JSON.parse(
    await fs.readFile(path.join(projectRoot, "_meta", "server-root-plan.json"), "utf8"),
  );
  const planNames = plan.items
    .filter((item) => item.kind === "config")
    .map((item) => normalizeConfigName(item.name ?? item.path ?? ""))
    .sort();
  assert.equal(planNames.length, 197);
  assert.deepEqual(names, planNames);
});

test("get/has/source 接受带/不带 .bin；all() 是 Map 副本", () => {
  const all = configs.all();
  assert.ok(all instanceof Map);
  assert.equal(all.size, 197);
  for (const [name, value] of all) {
    assert.equal(configs.get(name), value);
  }

  const sample = "c4h5arge_cfg";
  assert.equal(configs.get(sample + ".bin"), configs.get(sample));
  assert.equal(configs.has(sample + ".bin"), true);
  assert.equal(configs.source(sample + ".bin"), "server_root");
  assert.equal(configs.has("does_not_exist_cfg"), false);
  assert.equal(configs.get("does_not_exist_cfg"), undefined);
  assert.equal(configs.source("does_not_exist_cfg"), undefined);

  // 修改 all() 返回的 Map 不影响内部数据。
  all.delete(sample);
  assert.equal(configs.has(sample), true);

  assert.equal(normalizeConfigName("foo_cfg.bin"), "foo_cfg");
  assert.equal(normalizeConfigName("some/dir/foo_cfg.BIN"), "foo_cfg");
  assert.equal(normalizeConfigName("foo_cfg"), "foo_cfg");
});

test("7 个更新表来源 server_root，且解析内容确实不同于 bcpzdir 旧副本", async () => {
  const expected = [...UPDATED_TABLES].sort();
  assert.equal(expected.length, 7);

  const oldPaths = await indexBcpzdirConfigs(projectRoot);
  assert.equal(oldPaths.size, 205);
  assert.equal(oldPaths.has("bcsgproto"), true); // 旧包里唯一的非 *_cfg 资源

  for (const name of configs.names()) {
    assert.ok(oldPaths.has(name), `bcpzdir should have an old copy of ${name}`);
  }

  // 逐字节比较：只有这 7 个 .bin 与旧副本不同。
  const byteDiffs = [];
  for (const name of configs.names()) {
    const current = await fs.readFile(path.join(configDir, `${name}.bin`));
    const old = await fs.readFile(oldPaths.get(name));
    if (!current.equals(old)) byteDiffs.push(name);
  }
  assert.deepEqual(byteDiffs.sort(), expected);

  // 解密后深比较：这 7 个的数据也各不相同（不是只换了密文/空白）。
  for (const name of expected) {
    assert.equal(configs.source(name), "server_root", name);
    assert.equal(configs.source(`${name}.bin`), "server_root", name);
    const oldParsed = parseConfig(await fs.readFile(oldPaths.get(name)));
    assert.equal(isDeepStrictEqual(oldParsed, configs.get(name)), false, name);
  }
  assert.deepEqual([...configs.differences()].sort(), expected);
});

test("解密算法：合成样本与真实样例的字节校验（可精确还原原文件）", async () => {
  // 合成样例：含中文（多字节 UTF-8）和奇数长度，验证正文 XOR 从下标 0 开始。
  const jsonBytes = Buffer.from('{"a":1,"name":"指尖像素城"}', "utf8");
  const synthetic = Buffer.alloc(4 + jsonBytes.length + 1);
  synthetic.writeUInt32LE(jsonBytes.length, 0);
  for (let i = 0; i < 4; i++) synthetic[i] ^= 40;
  for (let i = 0; i < jsonBytes.length; i++) {
    synthetic[4 + i] = jsonBytes[i] ^ (i % 2 === 0 ? 40 : 18);
  }
  synthetic[4 + jsonBytes.length] = 0; // 密文填充字节：明文是 18/40，密文为 0
  assert.deepEqual(decryptConfig(synthetic), jsonBytes);
  assert.deepEqual(parseConfig(synthetic), { a: 1, name: "指尖像素城" });

  // 真实样例：长度头、每字节 ^40、正文循环 XOR、末尾 0 填充、再加密逐字节相等。
  for (const name of ["c4h5arge_cfg", "g4i5ft_cfg", "m4a5il_cfg"]) {
    const raw = await fs.readFile(path.join(configDir, `${name}.bin`));
    const header = Buffer.from(raw.subarray(0, 4));
    for (let i = 0; i < 4; i++) header[i] ^= 40;
    const length = header.readUInt32LE(0);

    assert.equal(length, raw.length - 4 - 1, `${name}: length field`);
    assert.equal(raw[4 + length], 0, `${name}: raw padding byte`);

    const payload = decryptConfig(raw);
    assert.equal(payload.length, length);
    assert.equal(payload[0], 0x7b, `${name}: decrypted JSON should start with "{"`);

    // 独立按算法逐字节解密正文并对比。
    const manual = Buffer.from(raw.subarray(4, 4 + length));
    for (let i = 0; i < manual.length; i++) manual[i] ^= i % 2 === 0 ? 40 : 18;
    assert.deepEqual(payload, manual, `${name}: manual XOR`);
    assert.doesNotThrow(() => JSON.parse(payload.toString("utf8")), `${name}: valid JSON`);

    // 按同样规则重新加密，必须与原文件逐字节一致。
    const rebuilt = Buffer.alloc(4 + length + 1);
    rebuilt.writeUInt32LE(length, 0);
    for (let i = 0; i < 4; i++) rebuilt[i] ^= 40;
    for (let i = 0; i < length; i++) {
      rebuilt[4 + i] = payload[i] ^ (i % 2 === 0 ? 40 : 18);
    }
    rebuilt[4 + length] = 0;
    assert.deepEqual(rebuilt, raw, `${name}: re-encryption`);
  }
});

test("server_root 缺失/损坏时用 bcpzdir 旧副本补齐，并标注来源", async () => {
  const tmp = await fs.mkdtemp(path.join(here, ".fallback-"));
  try {
    await fs.mkdir(path.join(tmp, "_meta"), { recursive: true });
    await fs.mkdir(path.join(tmp, "server_root", "config"), { recursive: true });
    await fs.mkdir(path.join(tmp, "remote", "bcpzdir"), { recursive: true });

    const corruptName = "yy_wish_recruit_cfg"; // server_root 有文件但内容损坏
    const missingName = "yy_hero_token_new_cfg"; // server_root 完全没有文件
    const realBcpzDir = path.join(projectRoot, "remote", "bcpzdir");
    const oldPaths = await indexBcpzdirConfigs(projectRoot);
    await fs.copyFile(
      path.join(realBcpzDir, "config.00a64.json"),
      path.join(tmp, "remote", "bcpzdir", "config.00a64.json"),
    );
    for (const name of [corruptName, missingName]) {
      const src = oldPaths.get(name);
      const dest = path.join(tmp, "remote", "bcpzdir", path.relative(realBcpzDir, src));
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(src, dest);
    }
    await fs.writeFile(
      path.join(tmp, "_meta", "server-root-plan.json"),
      JSON.stringify({
        items: [
          { kind: "config", name: corruptName },
          { kind: "config", name: missingName },
        ],
      }),
    );
    await fs.writeFile(path.join(tmp, "server_root", "config", `${corruptName}.bin`), "corrupt");

    const partial = await loadConfigs(tmp);
    assert.deepEqual(partial.names(), [missingName, corruptName].sort());
    for (const name of [corruptName, missingName]) {
      assert.equal(partial.has(name), true, name);
      assert.equal(partial.source(name), "bcpzdir", name);
      assert.ok(
        isDeepStrictEqual(
          partial.get(name),
          parseConfig(await fs.readFile(oldPaths.get(name))),
        ),
        name,
      );
    }
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
});
