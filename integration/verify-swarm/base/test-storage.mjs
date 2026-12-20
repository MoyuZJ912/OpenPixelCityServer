// verifier-1 独立 storage 复核（直接 import 实现模块做白盒检查，只读实现）。
// 用法：node test-storage.mjs [--out out/storage.json]
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

const arg = (k, d) => {
  const i = process.argv.indexOf("--" + k);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const BASE = new URL("../../..", import.meta.url).pathname.replace(/\/$/, "");
const results = [];
const evidence = {};
const at = new Date().toISOString();
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail: String(detail).slice(0, 700) });
  console.log(ok ? "PASS" : "FAIL", name, String(detail).slice(0, 300));
}
function saveOut() {
  const file = arg("out", "");
  if (file) fs.writeFileSync(file, JSON.stringify({ at, results, evidence }, null, 2));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${failed.length ? "FAILED" : "ALL_OK"} ${results.length - failed.length}/${results.length}`);
  if (failed.length) {
    for (const f of failed) console.log("FAILED:", f.name, "|", f.detail);
    process.exitCode = 1;
  }
}

const root = path.join(BASE, "integration", "verify-swarm", "base", "tmp-store");
const guard = path.resolve(root);
if (!guard.startsWith(path.join(BASE, "integration", "verify-swarm", "base"))) throw new Error("refuse");
fs.rmSync(root, { recursive: true, force: true });
fs.mkdirSync(root, { recursive: true });

const mod = await import(`file://${BASE}/private-server/src/storage/index.js`);
const { createStore, PLAYER_LIMIT } = mod;
const logs = [];
const mk = (dir, opts = {}) => createStore({ dataDir: dir, log: (m) => logs.push(m), ...opts });

async function run() {
  check("PLAYER_LIMIT 常量=8", PLAYER_LIMIT === 8, String(PLAYER_LIMIT));

  // ---------- 基础 + 每写持久化 ----------
  const dir1 = path.join(root, "s1");
  let store = mk(dir1);
  check("空库初始化 stats accounts=0 players=0", store.stats().accounts === 0 && store.stats().players === 0, JSON.stringify(store.stats()));
  check("store.json 已创建", fs.existsSync(path.join(dir1, "store.json")), "");
  const acc = store.getOrCreateAccount("u-1", { channel: "1023513_823", ver: "v" });
  check("getOrCreateAccount: token 稳定 local-token-u-1、players=[]", acc.token === "local-token-u-1" && Array.isArray(acc.players) && acc.players.length === 0, JSON.stringify(acc).slice(0, 200));
  check("账号 meta 落盘（channel/ver）", acc.channel === "1023513_823" && acc.ver === "v", "");

  const p1 = store.createPlayer("u-1", { name: "甲", sex: 1 });
  check(
    "createPlayer: id uint32>=100001、level=1、exp=0、openTime 秒、state={}",
    Number.isInteger(p1.id) && p1.id >= 100001 && p1.id <= 0xffffffff && p1.level === 1 && p1.exp === 0 &&
      Number.isInteger(p1.openTime) && p1.openTime > 1700000000 && p1.state && typeof p1.state === "object",
    JSON.stringify(p1).slice(0, 300),
  );
  check("account.players 同步包含新角色", store.getAccount("u-1").players.includes(p1.id), JSON.stringify(store.getAccount("u-1").players));
  // 直接读文件确认每个写操作立即落盘
  const disk1 = JSON.parse(fs.readFileSync(path.join(dir1, "store.json"), "utf8"));
  check("createPlayer 后立即写入 store.json", !!disk1.players?.[String(p1.id)] && disk1.players[String(p1.id)].name === "甲", "");
  check("原子写无残留 tmp 文件", fs.readdirSync(dir1).every((f) => !f.endsWith(".tmp")), JSON.stringify(fs.readdirSync(dir1)));

  // 角色上限
  for (let i = 2; i <= 8; i++) store.createPlayer("u-1", { name: `角色${i}`, sex: i % 2 });
  check("可创建到 8 个角色", store.listPlayers("u-1").length === 8, `count=${store.listPlayers("u-1").length}`);
  let limitErr = null;
  try { store.createPlayer("u-1", { name: "第9个", sex: 1 }); } catch (e) { limitErr = e; }
  check("第 9 个角色抛 PLAYER_LIMIT", !!limitErr && (limitErr.code === "PLAYER_LIMIT" || /PLAYER_LIMIT/.test(limitErr.message)), limitErr?.code + " " + limitErr?.message);
  check("失败后角色数仍为 8", store.listPlayers("u-1").length === 8, "");

  // state 保存
  const target = store.getPlayer(p1.id);
  target.state = { bag: { gold: 5, items: [1, 2, 3] }, flags: { intro: true } };
  target.level = 10;
  store.savePlayer(target);
  check("savePlayer 更新 state/level 并落盘", store.getPlayer(p1.id).level === 10 && store.getPlayer(p1.id).state.bag.gold === 5, JSON.stringify(store.getPlayer(p1.id).state));

  // 重启（新实例）读取
  store = mk(dir1);
  const list = store.listPlayers("u-1");
  check("重启(新实例)后账号/8 个角色仍在", !!store.getAccount("u-1") && list.length === 8, `count=${list.length}`);
  check("重启后 token 稳定", store.getAccount("u-1").token === "local-token-u-1", "");
  const p1b = store.getPlayer(p1.id);
  check(
    "重启后 state/level/name/openTime 保留",
    p1b && p1b.level === 10 && p1b.state?.bag?.gold === 5 && Array.isArray(p1b.state?.bag?.items) && p1b.name === "甲" && p1b.openTime === p1.openTime,
    JSON.stringify(p1b?.state).slice(0, 200),
  );
  check("重启后 nextId 不重复（> 最大 id）", store.nextId("player") > Math.max(...list.map((p) => p.id)), "");
  check("nextId('guild') 独立计数器从 1 起", store.nextId("guild") === 1 && store.nextId("guild") === 2, "");
  check("nextId('__proto__') 被拒绝", (() => { try { store.nextId("__proto__"); return false; } catch { return true; } })(), "");
  check("getPlayer 接受 'h~l' 字符串", store.getPlayer(`${Math.floor(p1.id / 4294967296)}~${p1.id >>> 0}`)?.id === p1.id, "");

  // savePlayer 迁移归属、账号一致性
  store.getOrCreateAccount("u-2");
  const moved = store.getPlayer(p1.id);
  moved.uid = "u-2";
  store.savePlayer(moved);
  check("角色迁移账号后从旧账号列表移除、加入新账号", !store.listPlayers("u-1").some((p) => p.id === p1.id) && store.listPlayers("u-2").some((p) => p.id === p1.id), "");
  check("迁移后 u-1 角色数=7", store.listPlayers("u-1").length === 7, String(store.listPlayers("u-1").length));

  // deletePlayer
  check("deletePlayer 返回 true 并移除", store.deletePlayer(p1.id) === true && store.getPlayer(p1.id) === null, "");

  // ---------- 损坏恢复 ----------
  const dir2 = path.join(root, "corrupt");
  fs.mkdirSync(dir2, { recursive: true });
  fs.writeFileSync(path.join(dir2, "store.json"), "{not-json");
  let store2 = null;
  let corruptErr = null;
  try { store2 = mk(dir2); } catch (e) { corruptErr = e; }
  const backups = fs.readdirSync(dir2).filter((f) => f.includes(".corrupt-") && f.endsWith(".bak"));
  check("损坏 store.json：不抛异常、备份为 .bak、重置空库", !corruptErr && !!store2 && store2.stats().accounts === 0 && backups.length === 1, `err=${corruptErr?.message} backups=${backups.join(",")}`);

  // ---------- prototype pollution 检查 ----------
  const dir3 = path.join(root, "proto");
  const store3 = mk(dir3);
  store3.getOrCreateAccount("u-3");
  const evil = JSON.parse('{"id":424242,"uid":"u-3","name":"x","__proto__":{"polluted":true}}');
  store3.savePlayer(evil);
  check("savePlayer 带 __proto__ 不污染 Object.prototype", ({}).polluted === undefined && Object.prototype.polluted === undefined, `{}polluted=${({}).polluted}`);
  check("getOrCreateAccount('__proto__') 作为 Map key 安全", store3.getOrCreateAccount("__proto__").uid === "__proto__" && ({}).polluted === undefined, "");

  // ---------- maxPlayers 选项 ----------
  const dir4 = path.join(root, "max2");
  const store4 = mk(dir4, { maxPlayers: 2 });
  store4.getOrCreateAccount("u-4");
  store4.createPlayer("u-4", { name: "a", sex: 1 });
  store4.createPlayer("u-4", { name: "b", sex: 1 });
  let e4 = null;
  try { store4.createPlayer("u-4", { name: "c", sex: 1 }); } catch (e) { e4 = e; }
  check("maxPlayers 选项生效（2 上限）", !!e4 && e4.code === "PLAYER_LIMIT" && store4.listPlayers("u-4").length === 2, e4?.code);

  // ---------- 数量边界 ----------
  let e5 = null;
  try { store3.getOrCreateAccount(""); } catch (e) { e5 = e; }
  check("空 uid 被拒绝", !!e5, e5?.message);
  // 极端 id 字符串不被接受
  check("getPlayer 非法 id 返回 null", store3.getPlayer("100000000000000000000") === null && store3.getPlayer("..") === null, "");
}

try {
  await run();
} catch (e) {
  check("storage 测试异常", false, e.stack || e.message);
  process.exitCode = 1;
}
evidence.logCount = logs.length;
evidence.storeSamples = { dir: root };
saveOut();
