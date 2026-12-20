import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../../src/storage/index.js";

const quiet = () => {};

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-storage-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeStore(t, extra = {}) {
  const dataDir = makeTempDir(t);
  const store = createStore({ dataDir, log: quiet, ...extra });
  return { dataDir, store, file: path.join(dataDir, "store.json") };
}

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}

function assertPlayerShape(player, uid) {
  assert.equal(typeof player.id, "number");
  assert.ok(Number.isInteger(player.id), "id must be integer");
  assert.ok(player.id >= 100001 && player.id <= 0xffffffff, "id must be in uint32 range");
  assert.equal(typeof player.uid, "string");
  assert.equal(player.uid, uid);
  assert.equal(typeof player.name, "string");
  assert.ok(player.name.length > 0);
  assert.equal(typeof player.sex, "number");
  assert.equal(typeof player.level, "number");
  assert.equal(typeof player.exp, "number");
  assert.equal(typeof player.createdAt, "number");
  assert.equal(typeof player.lastLoginAt, "number");
  assert.equal(typeof player.openTime, "number");
  assert.equal(typeof player.loginCount, "number");
  assert.equal(typeof player.state, "object");
  assert.ok(player.state !== null && !Array.isArray(player.state));
}

test("账号：uid 数字/字符串统一、token 稳定、meta 与额外字段持久化", (t) => {
  const { dataDir, store, file } = makeStore(t);
  const before = Date.now();
  const acc = store.getOrCreateAccount(100001, { channel: "1023513_823" });
  assert.equal(acc.uid, "100001");
  assert.equal(acc.token, "local-token-100001");
  assert.equal(acc.channel, "1023513_823");
  assert.deepEqual(acc.players, []);
  assert.ok(acc.createdAt >= before && acc.createdAt <= Date.now());
  assert.equal(acc.lastLoginAt, acc.createdAt);
  const firstLoginAt = acc.lastLoginAt;

  const again = store.getOrCreateAccount("100001", { channel: "1023513_824", tags: ["a", "b"] });
  assert.equal(again, acc);
  assert.equal(again.token, "local-token-100001");
  assert.equal(again.createdAt, acc.createdAt);
  assert.ok(again.lastLoginAt >= firstLoginAt);
  assert.equal(again.channel, "1023513_824");
  assert.deepEqual(again.tags, ["a", "b"]);
  assert.equal(store.getAccount(100001), acc);
  assert.equal(store.getAccount("100001"), acc);
  assert.equal(store.getAccount("not-exist"), null);
  assert.equal(store.stats().accounts, 1);
  assert.equal(store.stats().file, file);

  // saveAccount 接受 uid 为数字的副本，保留账号对象引用
  const saved = store.saveAccount({ ...acc, uid: 100001, channel: "saved", extraAccountField: { x: 1 } });
  assert.equal(saved, acc);
  assert.equal(saved.uid, "100001");
  assert.equal(saved.channel, "saved");
  assert.deepEqual(saved.extraAccountField, { x: 1 });
  assert.equal(store.flush(), true);

  // 已立即落盘
  const onDisk = readJson(file);
  assert.equal(onDisk.accounts["100001"].channel, "saved");
  assert.deepEqual(onDisk.accounts["100001"].extraAccountField, { x: 1 });

  // 重启（新实例）后保留
  const store2 = createStore({ dataDir, log: quiet });
  const reloaded = store2.getAccount(100001);
  assert.ok(reloaded);
  assert.equal(reloaded.token, "local-token-100001");
  assert.equal(reloaded.createdAt, acc.createdAt);
  assert.equal(reloaded.channel, "saved");
  assert.deepEqual(reloaded.extraAccountField, { x: 1 });
  assert.deepEqual(reloaded.tags, ["a", "b"]);
  assert.equal(store2.stats().accounts, 1);
});

test("角色：默认字段、自动 id、默认名与性别、int64 查找", (t) => {
  const { store, file } = makeStore(t);
  const acc = store.getOrCreateAccount("100002");
  const p = store.createPlayer(acc.uid, { name: " 阿狸 ", sex: 2 });
  assertPlayerShape(p, "100002");
  assert.equal(p.id, 100001);
  assert.equal(p.name, "阿狸");
  assert.equal(p.sex, 2);
  assert.equal(p.level, 1);
  assert.equal(p.exp, 0);
  assert.deepEqual(p.state, {});
  assert.equal(p.loginCount, 0);
  assert.ok(Math.abs(p.openTime - Math.floor(Date.now() / 1000)) <= 2);
  assert.ok(p.createdAt > 1e12, "createdAt 使用毫秒时间戳");
  assert.equal(p.lastLoginAt, p.createdAt);

  const p2 = store.createPlayer(100002, {});
  assertPlayerShape(p2, "100002");
  assert.equal(p2.id, 100002);
  assert.equal(p2.name, "玩家100002");
  assert.equal(p2.sex, 1);
  assert.notEqual(p2.id, p.id);

  const list = store.listPlayers(100002);
  assert.deepEqual(list.map((x) => x.id), [100001, 100002]);
  assert.deepEqual(store.getAccount("100002").players, [100001, 100002]);
  assert.equal(store.getPlayer(100001), p);
  assert.equal(store.getPlayer("100002"), p2);
  assert.equal(store.getPlayer("0~100002"), p2);
  assert.equal(store.getPlayer(0xffffffff), null);
  assert.equal(store.getPlayer("not-an-id"), null);

  const st = store.stats();
  assert.equal(st.accounts, 1);
  assert.equal(st.players, 2);
  assert.equal(st.file, file);

  const onDisk = readJson(file);
  assert.deepEqual(onDisk.accounts["100002"].players, [100001, 100002]);
  assert.equal(onDisk.players["100001"].name, "阿狸");
  assert.equal(onDisk.players["100002"].name, "玩家100002");
});

test("角色：savePlayer 立即落盘，改名/状态/额外字段重启保留", (t) => {
  const { dataDir, store, file } = makeStore(t);
  const acc = store.getOrCreateAccount("100003", { channel: "chan" });
  const p = store.createPlayer(acc.uid, { name: "旧名", sex: 1 });
  p.name = "新名";
  p.sex = 2;
  p.level = 12;
  p.exp = 345;
  p.loginCount = 3;
  p.lastLoginAt = p.createdAt + 5000;
  p.state = { gold: 999, nested: { arr: [1, 2, 3] }, flags: { a: true } };
  p.inventory = [{ itemId: 7, count: 2 }];
  assert.equal(store.savePlayer(p), p);

  // 不调用 flush 也已经在磁盘上
  const onDisk = readJson(file);
  assert.equal(onDisk.players[String(p.id)].name, "新名");
  assert.deepEqual(onDisk.players[String(p.id)].state, p.state);
  assert.deepEqual(onDisk.players[String(p.id)].inventory, [{ itemId: 7, count: 2 }]);

  // 重启（新实例）
  const store2 = createStore({ dataDir, log: quiet });
  const rp = store2.getPlayer(p.id);
  assert.ok(rp);
  assertPlayerShape(rp, "100003");
  assert.equal(rp.name, "新名");
  assert.equal(rp.sex, 2);
  assert.equal(rp.level, 12);
  assert.equal(rp.exp, 345);
  assert.equal(rp.loginCount, 3);
  assert.equal(rp.lastLoginAt, p.createdAt + 5000);
  assert.deepEqual(rp.state, p.state);
  assert.deepEqual(rp.inventory, [{ itemId: 7, count: 2 }]);
  const racc = store2.getAccount(100003);
  assert.equal(racc.token, "local-token-100003");
  assert.equal(racc.channel, "chan");
  assert.deepEqual(racc.players, [p.id]);
  assert.equal(store2.stats().accounts, 1);
  assert.equal(store2.stats().players, 1);

  // 只传 id/state 的部分保存也应合并并保留其它字段
  store2.savePlayer({ id: rp.id, state: { gold: 1000 } });
  assert.equal(store2.getPlayer(p.id).name, "新名");
  assert.deepEqual(store2.getPlayer(p.id).state, { gold: 1000 });
  const store3 = createStore({ dataDir, log: quiet });
  assert.equal(store3.getPlayer(p.id).state.gold, 1000);
});

test("角色：单账号 8 个上限、id 全局唯一递增", (t) => {
  const { dataDir, store, file } = makeStore(t);
  const acc = store.getOrCreateAccount("100004");
  assert.equal(store.maxPlayers, 8);
  const ids = [];
  for (let i = 0; i < 8; i++) {
    ids.push(store.createPlayer(acc.uid, { name: `角色${i}`, sex: i % 2 ? 1 : 2 }).id);
  }
  assert.deepEqual(ids, [100001, 100002, 100003, 100004, 100005, 100006, 100007, 100008]);

  assert.throws(
    () => store.createPlayer(acc.uid, { name: "第九个" }),
    (err) => err && err.code === "PLAYER_LIMIT" && err.limit === 8,
  );
  assert.equal(store.listPlayers(acc.uid).length, 8);
  assert.equal(store.getAccount(acc.uid).players.length, 8);
  assert.equal(store.stats().players, 8);

  const other = store.getOrCreateAccount("100005");
  const p9 = store.createPlayer(other.uid, { name: "别的账号" });
  assert.equal(p9.id, 100009);
  assert.ok(ids.every((id) => id !== p9.id));

  // 重启后上限与唯一 id 仍成立
  const store2 = createStore({ dataDir, log: quiet });
  assert.equal(store2.listPlayers("100004").length, 8);
  assert.throws(
    () => store2.createPlayer("100004", { name: "仍然超限" }),
    (err) => err && err.code === "PLAYER_LIMIT",
  );
  assert.equal(store2.getPlayer(100009).name, "别的账号");
  const p10 = store2.createPlayer("100005", { name: "再来一个" });
  assert.equal(p10.id, 100010);
  const raw = readJson(file);
  assert.equal(Object.keys(raw.players).length, 10);
  assert.equal(store2.stats().accounts, 2);
  assert.equal(store2.stats().players, 10);
});

test("角色：deletePlayer 清理账号列表、持久化、id 不复用", (t) => {
  const { dataDir, store, file } = makeStore(t);
  const acc = store.getOrCreateAccount("100006");
  const p1 = store.createPlayer(acc.uid, { name: "甲" });
  const p2 = store.createPlayer(acc.uid, { name: "乙" });
  assert.equal(store.deletePlayer(p1.id), true);
  assert.equal(store.deletePlayer(p1.id), false);
  assert.equal(store.deletePlayer("bogus"), false);
  assert.equal(store.getPlayer(p1.id), null);
  assert.deepEqual(store.listPlayers(acc.uid).map((p) => p.id), [p2.id]);
  assert.deepEqual(store.getAccount(acc.uid).players, [p2.id]);

  const onDisk = readJson(file);
  assert.equal(onDisk.players[String(p1.id)], undefined);
  assert.ok(onDisk.players[String(p2.id)]);

  const store2 = createStore({ dataDir, log: quiet });
  assert.equal(store2.getPlayer(p1.id), null);
  assert.deepEqual(store2.listPlayers("100006").map((p) => p.id), [p2.id]);
  assert.equal(store2.deletePlayer(`0~${p2.id}`), true);
  assert.equal(store2.listPlayers("100006").length, 0);
  assert.deepEqual(store2.getAccount("100006").players, []);

  const p3 = store2.createPlayer("100006", { name: "丙" });
  assert.ok(p3.id > p2.id, "删除后 id 不复用");
  assert.equal(p3.id, 100003);
  const store3 = createStore({ dataDir, log: quiet });
  assert.equal(store3.stats().accounts, 1);
  assert.equal(store3.stats().players, 1);
  assert.equal(store3.getPlayer(100003).name, "丙");
});

test("nextId 计数器持久化；reset 清空并重建空库", (t) => {
  const { dataDir, store, file } = makeStore(t);
  assert.equal(store.nextId("mail"), 1);
  assert.equal(store.nextId("mail"), 2);
  assert.equal(store.nextId("player"), 100001);
  assert.equal(store.nextId("player"), 100002);
  const acc = store.getOrCreateAccount("100007");
  const p = store.createPlayer(acc.uid, { name: "计数器后" });
  assert.equal(p.id, 100003);

  const store2 = createStore({ dataDir, log: quiet });
  assert.equal(store2.nextId("mail"), 3);
  assert.equal(store2.nextId("player"), 100004);
  assert.equal(store2.reset(), true);
  assert.deepEqual(store2.stats(), { accounts: 0, players: 0, file });
  assert.equal(store2.getAccount("100007"), null);

  const empty = readJson(file);
  assert.deepEqual(empty.accounts, {});
  assert.deepEqual(empty.players, {});
  assert.equal(empty.counters.player, 100000);

  const store3 = createStore({ dataDir, log: quiet });
  assert.equal(store3.stats().accounts, 0);
  assert.equal(store3.stats().players, 0);
  assert.equal(store3.nextId("player"), 100001);
  const acc2 = store3.getOrCreateAccount("100008");
  const p2 = store3.createPlayer(acc2.uid, { name: "重置后" });
  assert.equal(p2.id, 100002);
});

test("deleteAccount 删除账号及归属角色、保护系统账号、持久化且不回收角色 ID", (t) => {
  const { dataDir, store } = makeStore(t);
  store.getOrCreateAccount("__xk_social_system__", { system: "social" });
  const a1 = store.getOrCreateAccount("700001", { username: "勇者甲" });
  const p1 = store.createPlayer(a1.uid, { name: "勇者甲" });
  const p2 = store.createPlayer(a1.uid, { name: "分身甲" });
  const a2 = store.getOrCreateAccount("700002", { username: "勇者乙" });
  const p3 = store.createPlayer(a2.uid, { name: "勇者乙" });

  // 系统账号与非数字账号禁止删除
  const denySys = store.deleteAccount("__xk_social_system__");
  assert.equal(denySys.deleted, false);
  assert.equal(denySys.rejected, true);
  assert.ok(store.getAccount("__xk_social_system__"));

  const denyAlpha = store.deleteAccount("abc");
  assert.equal(denyAlpha.deleted, false);
  assert.equal(denyAlpha.rejected, true);

  // 删除不存在的数值账号
  const missing = store.deleteAccount("999999");
  assert.equal(missing.deleted, false);
  assert.equal(missing.rejected, false);

  // 正常删除 700001 及其两个角色，不影响 700002
  const res = store.deleteAccount("700001");
  assert.equal(res.deleted, true);
  assert.equal(res.rejected, false);
  assert.deepEqual(res.playerIds.sort((a, b) => a - b), [p1.id, p2.id].sort((a, b) => a - b));
  assert.equal(store.getAccount("700001"), null);
  assert.equal(store.getPlayer(p1.id), null);
  assert.equal(store.getPlayer(p2.id), null);
  assert.ok(store.getAccount("700002"));
  assert.ok(store.getPlayer(p3.id));

  // 重启后仍已删除，且新建角色 ID 继续递增不复用
  const store2 = createStore({ dataDir, log: quiet });
  assert.equal(store2.getAccount("700001"), null);
  assert.equal(store2.getPlayer(p1.id), null);
  assert.equal(store2.getPlayer(p2.id), null);
  const a3 = store2.getOrCreateAccount("700003");
  const p4 = store2.createPlayer(a3.uid, { name: "勇者丙" });
  assert.ok(p4.id > p3.id);
});
