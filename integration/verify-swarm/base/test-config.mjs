// verifier-1 独立 config 复核：197/197 解密、7 个更新表来自 server_root。
// 用法：node test-config.mjs [--out out/config.json]
import fs from "node:fs";
import path from "node:path";

const arg = (k, d) => {
  const i = process.argv.indexOf("--" + k);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const BASE = new URL("../../..", import.meta.url).pathname.replace(/\/$/, "");
const SRC = process.env.XK_ROOT || path.resolve(BASE, "..");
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

// CCByte.getUTF8OfKey(4648)：len 4 字节 LE 每字节 ^40；正文与 [40,18] 循环 XOR
const KEY = 4648;
const K0 = KEY & 0xff; // 40
const K1 = (KEY >> 8) & 0xff; // 18
function decryptConfig(raw) {
  if (raw.length < 4) throw new Error("too short");
  const header = Buffer.from(raw.subarray(0, 4));
  for (let i = 0; i < 4; i++) header[i] ^= K0;
  const len = header.readUInt32LE(0);
  if (len > raw.length - 4) throw new Error(`declared ${len} > payload ${raw.length - 4}`);
  const body = Buffer.from(raw.subarray(4));
  for (let i = 0; i < body.length; i++) body[i] ^= i % 2 === 0 ? K0 : K1;
  return body.subarray(0, len);
}
function parseConfig(raw) {
  const text = decryptConfig(raw).toString("utf8");
  return JSON.parse(text);
}

// Cocos 压缩 UUID（22 字符 base64）→ 标准 UUID
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
function decodeUuid(compressed) {
  const s = compressed.split("@")[0];
  if (s.length !== 22) return s;
  let hex = s.slice(0, 2);
  for (let i = 2; i < 22; i += 2) {
    const a = B64.indexOf(s[i]);
    const b = B64.indexOf(s[i + 1]);
    if (a < 0 || b < 0) return s;
    hex += (a >> 2).toString(16);
    hex += (((a & 3) << 2) | (b >> 4)).toString(16);
    hex += (b & 0xf).toString(16);
  }
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

// 从 remote/bcpzdir bundle 独立解析旧副本路径
function indexBcpzdir(root) {
  const dir = path.join(root, "remote", "bcpzdir");
  const configName = fs.readdirSync(dir).filter((f) => /^config\.[^.]+\.json$/.test(f)).sort()[0];
  if (!configName) return new Map();
  const bundle = JSON.parse(fs.readFileSync(path.join(dir, configName), "utf8"));
  const versions = new Map();
  const vn = bundle.versions?.native;
  if (Array.isArray(vn)) for (let i = 0; i + 1 < vn.length; i += 2) versions.set(Number(vn[i]), vn[i + 1]);
  const map = new Map();
  for (const [key, value] of Object.entries(bundle.paths || {})) {
    if (!Array.isArray(value) || typeof value[0] !== "string") continue;
    const idx = Number(key);
    const compressed = bundle.uuids?.[idx];
    const hash = versions.get(idx);
    if (typeof compressed !== "string" || !hash) continue;
    const uuid = decodeUuid(compressed);
    map.set(value[0], path.join(dir, "native", uuid.slice(0, 2), `${uuid}.${hash}.bin`));
  }
  return map;
}

function deepEqual(a, b) {
  try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
}

async function run() {
  const srDir = path.join(SRC, "server_root", "config");
  const srNames = fs.readdirSync(srDir).filter((f) => /\.bin$/.test(f)).map((f) => f.replace(/\.bin$/, "")).sort();
  check("server_root/config 有 197 个 .bin", srNames.length === 197, `count=${srNames.length}`);
  evidence.serverRootNames = srNames.length;

  // 独立全量解密
  const parsed = new Map();
  const failures = [];
  for (const name of srNames) {
    try {
      const raw = fs.readFileSync(path.join(srDir, `${name}.bin`));
      const obj = parseConfig(raw);
      if (obj === null || typeof obj !== "object") throw new Error("not object/array");
      parsed.set(name, obj);
    } catch (e) {
      failures.push(`${name}: ${e.message}`);
    }
  }
  check("独立解密 197/197 为合法 JSON", parsed.size === 197 && failures.length === 0, `ok=${parsed.size} failures=${JSON.stringify(failures.slice(0, 5))}`);

  // 与 bcpzdir 旧副本对比
  const old = indexBcpzdir(SRC);
  evidence.bcpzdirResolved = old.size;
  const diffs = [];
  const compared = [];
  let oldFail = [];
  for (const [name, file] of old) {
    if (!parsed.has(name)) continue;
    if (!fs.existsSync(file)) { oldFail.push(`${name}: missing ${file}`); continue; }
    try {
      const oldObj = parseConfig(fs.readFileSync(file));
      compared.push(name);
      if (!deepEqual(oldObj, parsed.get(name))) diffs.push(name);
    } catch (e) {
      oldFail.push(`${name}: ${e.message}`);
    }
  }
  const expected = ["c4h5arge_cfg", "g4i5ft_cfg", "a4c5tivity_gift_cfg", "g4e5ar_cfg", "yy_gold_stone_cfg", "yy_wish_recruit_cfg", "yy_hero_token_new_cfg"].sort();
  evidence.diffs = { compared: compared.length, differing: diffs.sort(), expected, oldFail: oldFail.slice(0, 5) };
  check("独立对比 bcpzdir 旧副本：比较数 >0", compared.length > 0, `compared=${compared.length} oldFail=${oldFail.slice(0, 3)}`);
  check(
    `独立对比：恰好 7 个表 server_root 与旧副本不同（${expected.join(",")}）`,
    diffs.sort().join(",") === expected.join(","),
    `actual=${diffs.sort().join(",")}`,
  );

  // 实现加载器 API 复核
  const mod = await import(`file://${BASE}/private-server/src/config/index.js`);
  const cfg = await mod.loadConfigs(SRC);
  check("实现 loadConfigs.names().length = 197", cfg.names().length === 197, `names=${cfg.names().length}`);
  const implAllServerRoot = cfg.names().every((n) => cfg.source(n) === "server_root");
  check("实现 config.source(name) 全部为 server_root", implAllServerRoot, cfg.names().filter((n) => cfg.source(n) !== "server_root").slice(0, 5));
  const implDiffs = cfg.differences().slice().sort();
  check("实现 config.differences() 等于 7 个更新表", implDiffs.join(",") === expected.join(","), implDiffs.join(","));
  check("实现 cfg.get 与独立解密结果一致（c4h5arge_cfg）", deepEqual(cfg.get("c4h5arge_cfg"), parsed.get("c4h5arge_cfg")), "");
  check("实现 cfg.get 接受 .bin 后缀且 has 正确", deepEqual(cfg.get("c4h5arge_cfg.bin"), parsed.get("c4h5arge_cfg")) && cfg.has("g4i5ft_cfg.bin") === true, "");
  check("实现全量 197 个与独立解密结果逐表一致", srNames.every((n) => deepEqual(cfg.get(n), parsed.get(n))), "");
  check("UPDATED_TABLES 常量与 7 个表一致", JSON.stringify([...mod.UPDATED_TABLES].sort()) === JSON.stringify(expected), JSON.stringify(mod.UPDATED_TABLES));

  // _meta/server-root-plan.json 计划名单
  try {
    const plan = JSON.parse(fs.readFileSync(path.join(SRC, "_meta", "server-root-plan.json"), "utf8"));
    const items = Array.isArray(plan.items) ? plan.items : [];
    const planCfg = items.filter((x) => x && x.kind === "config").map((x) => path.basename(String(x.name ?? x.path ?? "")).replace(/\.bin$/, "")).filter(Boolean);
    evidence.planConfigCount = planCfg.length;
    check("_meta/server-root-plan.json 配置计划名单存在且包含 7 个更新表", expected.every((n) => planCfg.includes(n)), `planConfig=${planCfg.length}`);
  } catch (e) {
    check("_meta/server-root-plan.json 可读", false, e.message);
  }
}

try {
  await run();
} catch (e) {
  check("config 测试异常", false, e.stack || e.message);
  process.exitCode = 1;
}
saveOut();
