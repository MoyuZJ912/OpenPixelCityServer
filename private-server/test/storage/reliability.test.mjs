import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../../src/storage/index.js";

const quiet = () => {};

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-storage-rel-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

test("首次启动：递归创建 dataDir/store.json，且只写给定目录", (t) => {
  const base = makeTempDir(t);
  const dataDir = path.join(base, "nested", "deeper", "data");
  const store = createStore({ dataDir, log: quiet });
  const file = path.join(dataDir, "store.json");
  assert.ok(fs.existsSync(file));
  assert.equal(store.stats().file, file);
  assert.equal(store.stats().accounts, 0);
  assert.equal(store.stats().players, 0);
  const raw = readJson(file);
  assert.equal(raw.version, 1);
  assert.deepEqual(raw.accounts, {});
  assert.deepEqual(raw.players, {});
  assert.equal(raw.counters.player, 100000);
  assert.deepEqual(fs.readdirSync(dataDir), ["store.json"]);
});

test("坏文件：JSON 解析失败时备份并重置，不崩溃", (t) => {
  const dir = makeTempDir(t);
  let store = createStore({ dataDir: dir, log: quiet });
  store.getOrCreateAccount("100010");
  store.createPlayer("100010", { name: "会被重置" });
  const file = store.stats().file;
  const bad = "{ this is not valid json";
  fs.writeFileSync(file, bad, "utf8");

  const logs = [];
  store = createStore({ dataDir: dir, log: (message) => logs.push(String(message)) });
  assert.equal(store.stats().accounts, 0);
  assert.equal(store.stats().players, 0);
  assert.equal(store.getAccount("100010"), null);

  const backups = fs.readdirSync(dir).filter((name) => name.startsWith("store.json.corrupt-"));
  assert.equal(backups.length, 1);
  assert.equal(fs.readFileSync(path.join(dir, backups[0]), "utf8"), bad);
  const raw = readJson(file);
  assert.deepEqual(raw.accounts, {});
  assert.deepEqual(raw.players, {});
  assert.ok(logs.some((line) => line.includes("corrupt")));

  // 恢复后仍可正常使用
  const acc = store.getOrCreateAccount("100011");
  const p = store.createPlayer(acc.uid, { name: "恢复后" });
  assert.equal(p.id, 100001);
  const store2 = createStore({ dataDir: dir, log: quiet });
  assert.equal(store2.getPlayer(100001).name, "恢复后");
});

test("坏文件：结构非法（accounts 数组 / 根为 null / 空文件）也备份重置", (t) => {
  const cases = [
    ["accounts-array", JSON.stringify({ accounts: [] })],
    ["root-null", "null"],
    ["root-array", "[]"],
    ["empty-file", ""],
  ];
  for (const [label, content] of cases) {
    const dir = makeTempDir(t);
    fs.writeFileSync(path.join(dir, "store.json"), content, "utf8");
    const logs = [];
    const store = createStore({ dataDir: dir, log: (message) => logs.push(String(message)) });
    assert.equal(store.stats().accounts, 0, label);
    assert.equal(store.stats().players, 0, label);
    assert.equal(store.getAccount("100012"), null, label);
    const backups = fs.readdirSync(dir).filter((name) => name.startsWith("store.json.corrupt-"));
    assert.equal(backups.length, 1, label);
    assert.ok(logs.some((line) => line.includes("corrupt")), label);
    assert.ok(store.getOrCreateAccount("100013"), label);
  }
});

test("并发保存：多次交错 savePlayer 后文件始终合法、无残余临时文件", async (t) => {
  const dir = makeTempDir(t);
  const store = createStore({ dataDir: dir, log: quiet });
  const acc = store.getOrCreateAccount("100020");
  const p1 = store.createPlayer(acc.uid, { name: "并发甲" });
  const p2 = store.createPlayer(acc.uid, { name: "并发乙" });
  const file = store.stats().file;

  const N = 120;
  const jobs = [];
  for (let i = 0; i < N; i++) {
    jobs.push(new Promise((resolve, reject) => {
      setImmediate(() => {
        try {
          const p = i % 2 === 0 ? p1 : p2;
          p.level = 1 + i;
          p.state.tick = (p.state.tick || 0) + 1;
          p.state.last = i;
          store.savePlayer(p);
          resolve();
        } catch (e) {
          reject(e);
        }
      });
    }));
  }
  await Promise.all(jobs);

  // 文件必须仍是合法 JSON，且所有写入都生效
  const parsed = readJson(file);
  const a = parsed.players[String(p1.id)];
  const b = parsed.players[String(p2.id)];
  assert.ok(a && b);
  assert.equal(a.state.tick + b.state.tick, N);
  assert.equal(store.getPlayer(p1.id).state.tick + store.getPlayer(p2.id).state.tick, N);
  assert.deepEqual(
    fs.readdirSync(dir).filter((name) => name.includes(".tmp")),
    [],
    "不应遗留临时文件",
  );
  assert.equal(fs.readdirSync(dir).filter((name) => name.includes("corrupt")).length, 0);

  const store2 = createStore({ dataDir: dir, log: quiet });
  assert.equal(store2.getPlayer(p1.id).state.tick + store2.getPlayer(p2.id).state.tick, N);
});
