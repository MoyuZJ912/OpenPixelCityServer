#!/usr/bin/env node
// B5 建议测试：对未注册 / cs-only 协议发送随机 payload，验证服务端不崩且后续 10002 心跳正常。
//
// 默认 dry-run（不连服务器），打印目标 id 与随机用例；加 --live 才实际连接：
//   node integration/coverage-matrix/b5-suggest.mjs
//   node integration/coverage-matrix/b5-suggest.mjs --live --port 9001
//   node integration/coverage-matrix/b5-suggest.mjs --live --port 9001 --include-stub --cases 5
//
// 说明：
// - 目标来自 coverage-export.js 的实时注册表状态；unhandled = 无 handler 且 s1toc2 无回包 schema；
// - 另加一组不在 xkpro 表里的未知 id（证明网关对未知 proto 不崩）；
// - --include-stub 会从“已注册表中有 s1toc2 schema 但未注册 handler”的 stub 中抽样，检查默认回包路径的抗随机输入能力；
// - 登录链路按 SWARM-CONTRACT §0 的真实客户端帧格式实现（2026-12-20 更新：C→S 含 seq，S→C 无内层 id，
//   首包 10006 用 key=1，之后 key=22）；编码/解码直接使用 private-server/src/codec 的导出来与当前服务端对齐。
//   不发送 10003（10003 仅 s1toc2 有，由服务端在 10005 成功后推送）。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectCoverage, DEFAULT_PROJECT_ROOT, DEFAULT_SERVER_ROOT } from "../../private-server/src/tools/coverage-export.js";
import { pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.join(DEFAULT_PROJECT_ROOT, "_meta", "xkpro.decoded.json");

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
}
const live = process.argv.includes("--live");
const includeStub = process.argv.includes("--include-stub");
const cases = Math.max(1, Number(arg("cases", "3")));
const host = arg("host", "127.0.0.1");
const port = Number(arg("port", "9001"));
const uid = arg("uid", "100001");
const channel = arg("channel", "1023513_823");
const ver = arg("ver", "1.3.1046000003");
const outPath = arg("out", null);
const seed = Number(arg("seed", "20261220"));

// 确定性 PRNG：同样的 seed 生成同样的随机 payload。
function mulberry32(a) {
  return function rnd() {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(seed);
const bytes = (n) => {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i++) out[i] = Math.floor(rnd() * 256);
  return out;
};
const hex = (u8) => Buffer.from(u8).toString("hex");

const proto = JSON.parse(fs.readFileSync(PROTO_PATH, "utf8"));
const c1Ids = new Set(Object.keys(proto.c1tos2).map(Number));
const s1Ids = new Set(Object.keys(proto.s1toc2).map(Number));

const cov = await collectCoverage({
  projectRoot: DEFAULT_PROJECT_ROOT,
  serverRoot: DEFAULT_SERVER_ROOT,
  protocolPath: PROTO_PATH,
  log: (...a) => process.stderr.write(a.join(" ") + "\n"),
});

const unhandled = cov.protocols.filter((p) => p.status === "unhandled").map((p) => p.id);
const stubIds = cov.protocols.filter((p) => p.status === "stub").map((p) => p.id);
// 若当前注册表全空（初始阶段），unhandled 只有 7 个 cs-only；stub 是其余 1495 个。
const stubSample = includeStub
  ? stubIds.filter((_, i) => i % Math.max(1, Math.ceil(stubIds.length / 20)) === 0).slice(0, 20)
  : [];
// 不在任何协议表的未知 id（未注册 proto），用于验证网关不会因缺表崩溃。
const unknown = [];
for (let id = 40000; id < 65600 && unknown.length < 10; id += 733) {
  if (!c1Ids.has(id) && !s1Ids.has(id)) unknown.push(id);
}

const targets = [];
for (const id of unhandled) targets.push({ id, kind: "unhandled" });
for (const id of unknown) targets.push({ id, kind: "unknown" });
for (const id of stubSample) targets.push({ id, kind: "stub-sample" });

const plan = [];
for (const t of targets) {
  for (let i = 0; i < cases; i++) {
    const len = i === 0 ? 0 : 1 + Math.floor(rnd() * 96);
    const payload = bytes(len);
    plan.push({ id: t.id, kind: t.kind, case: i, len, payloadHex: hex(payload) });
  }
}

const summary = {
  mode: live ? "live" : "dry-run",
  generatedAt: new Date().toISOString(),
  seed,
  targetCounts: {
    unhandled: unhandled.length,
    unknown: unknown.length,
    stubSample: stubSample.length,
    totalIds: targets.length,
    frames: plan.length,
  },
  unhandledIds: unhandled,
  unknownIds: unknown,
  stubSampleIds: stubSample,
  matrixStatusSnapshot: cov.counts.byStatus,
  live: null,
};

if (!live) {
  const preview = plan.slice(0, 8).map((p) => ({ id: p.id, kind: p.kind, len: p.len, payloadHex: p.payloadHex.slice(0, 40) }));
  console.log(JSON.stringify({ ...summary, preview, note: "dry-run：未连接服务器。加 --live --port <ws端口> 执行真实 B5 测试。" }, null, 2));
  if (outPath) {
    fs.writeFileSync(path.resolve(outPath), JSON.stringify({ ...summary, plan }, null, 2) + "\n");
    console.error(`[b5] wrote ${path.resolve(outPath)}`);
  }
  process.exit(0);
}

// ---------- live 客户端（按当前 codec 契约） ----------
class CodecClient {
  constructor({ host, port, codecMod, protoTable, log = () => {} }) {
    this.url = `ws://${host}:${port}/xkminirelease_1`;
    this.codec = codecMod;
    this.proto = protoTable;
    this.log = log;
    this.key = codecMod.INITIAL_KEY ?? 1;
    this.seq = codecMod.USE_IDX ?? 0;
    this.seen = [];
    this.waiters = new Map();
  }
  connect() {
    return new Promise((res, rej) => {
      const ws = new WebSocket(this.url);
      ws.binaryType = "arraybuffer";
      this.ws = ws;
      ws.onopen = () => res();
      ws.onerror = (e) => rej(new Error("ws error " + (e?.message || "")));
      ws.onclose = () => this.log("ws closed");
      ws.onmessage = (ev) => {
        let fr;
        try { fr = this.codec.parseSCFrame(new Uint8Array(ev.data), this.key); } catch (e) { this.log("parse error", e.message); return; }
        if (!fr) { this.log("bad SC frame"); return; }
        const fields = this.proto.s1toc2[String(fr.id)] || [];
        let msg = {};
        if (fields.length) {
          try { msg = this.codec.decodeFields(fields, fr.codec); } catch (e) { this.log("decode error", fr.id, e.message); }
        }
        if (fr.id === 10006) {
          if (msg.k2e3y !== undefined) this.key = msg.k2e3y;
          if (msg.s2e3q !== undefined) this.seq = msg.s2e3q;
        }
        this.seen.push({ id: fr.id, msg });
        const list = this.waiters.get(fr.id);
        if (list && list.length) { const w = list.shift(); w(msg); }
      };
    });
  }
  waitFor(id, timeout = 5000) {
    const hit = this.seen.find((x) => x.id === id);
    if (hit) { this.seen.splice(this.seen.indexOf(hit), 1); return Promise.resolve(hit.msg); }
    return new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`timeout waiting ${id}`)), timeout);
      const wrap = (m) => { clearTimeout(t); resolve(m); };
      if (!this.waiters.has(id)) this.waiters.set(id, []);
      this.waiters.get(id).push(wrap);
    });
  }
  send(id, obj = {}) {
    const fields = this.proto.c1tos2[String(id)];
    if (!fields) throw new Error(`unknown C->S id ${id}`);
    const codecBytes = fields.length ? this.codec.encodeFields(fields, obj) : new Uint8Array(0);
    this.sendRaw(id, codecBytes);
  }
  sendRaw(id, payload) {
    const frame = this.codec.buildCSFrame(id, payload, this.key, this.seq);
    this.ws.send(frame);
    this.seq = this.seq + 1 > 127 ? 0 : this.seq + 1;
  }
  close() { try { this.ws.close(); } catch {} }
}

// ---------- live ----------
if (plan.length === 0) {
  console.log(JSON.stringify({ ...summary, note: "没有目标 id（注册表可能已全覆盖）。" }, null, 2));
  process.exit(0);
}
const log = (...a) => console.error("[b5]", ...a);
const codecMod = await import(pathToFileURL(path.join(DEFAULT_SERVER_ROOT, "src", "codec", "index.js")).href);
const client = new CodecClient({ host, port, codecMod, protoTable: proto, log });
const checks = [];
const check = (name, ok, detail = "") => {
  checks.push({ name, ok: !!ok, detail });
  console.error(ok ? "PASS" : "FAIL", name, detail);
};
try {
  await client.connect();
  const m06 = await client.waitFor(10006, 4000).catch(() => null);
  check("WS 首包 10006 密钥参数", m06 && m06.s2e3q === 39 && m06.k2e3y === 22, JSON.stringify(m06));
  client.send(10002);
  const m02a = await client.waitFor(10002, 4000).catch(() => null);
  check("随机数据前 10002 心跳", m02a && typeof m02a.t2i3me === "number" && m02a.t2i3me > 0, JSON.stringify(m02a));

  const j = {
    os: "windows", client_ori_version: ver,
    evtInfo: { share_id: 0, share_time: 0, is_new: 0 },
    client_id: "823", pid: "823", gid: "1023513", goodShow: 0, location: "local", username: "b5-test", timestamp: Date.now(),
  };
  client.send(10000, {
    p2l3atform: "1023513", s2e3rver_id: 1, a2c3count: uid, c2h3annel: channel,
    t2i3mestamp: Date.now(), t2o3ken: "local-token-" + uid, c2l3ient_ver: ver, j2s3on: JSON.stringify(j), c2o3okie: "",
  });
  const m00 = await client.waitFor(10000, 5000).catch(() => null);
  check("10000 登录", m00 && m00.c2o3de === 1, m00 ? `code=${m00.c2o3de}` : "timeout");
  let roleId = null;
  if (m00 && Array.isArray(m00.p2l3ayer_list) && m00.p2l3ayer_list.length) roleId = m00.p2l3ayer_list[0].p2l3ayer_id;
  if (!roleId) {
    client.send(10004);
    const m04 = await client.waitFor(10004, 5000).catch(() => null);
    roleId = m04?.p2l3ayer_id;
    if (roleId) {
      client.send(11716, { n2a3me: "B5Test", s2e3x: 1 });
      const m716 = await client.waitFor(11716, 4000).catch(() => null);
      check("11716 角色创建确认", m716 && m716.c2o3de !== 0, JSON.stringify(m716));
    }
  }
  check("拿到角色 id", !!roleId, String(roleId));
  if (roleId) {
    client.send(10005, { p2l3ayer_id: roleId });
    const m05 = await client.waitFor(10005, 5000).catch(() => null);
    check("10005 进入角色", m05 && m05.c2o3de !== 0, JSON.stringify(m05));
    await client.waitFor(10003, 1500).catch(() => null);
  }

  // 发送随机 payload 帧（可能触发 schema 解码失败/忽略；服务端必须不崩）。
  let sent = 0;
  for (const p of plan) {
    if (client.ws.readyState !== 1) break;
    const payload = Uint8Array.from(Buffer.from(p.payloadHex, "hex"));
    client.sendRaw(p.id, payload);
    sent++;
  }
  await new Promise((r) => setTimeout(r, 600));
  check("随机帧全部发送且连接仍打开", sent === plan.length && client.ws.readyState === 1, `sent=${sent}/${plan.length} readyState=${client.ws.readyState}`);

  client.send(10002);
  const m02b = await client.waitFor(10002, 5000).catch(() => null);
  check("随机数据后 10002 心跳仍正常（B5 核心）", m02b && typeof m02b.t2i3me === "number" && m02b.t2i3me > 0, JSON.stringify(m02b));
  client.send(10002);
  const m02c = await client.waitFor(10002, 5000).catch(() => null);
  check("连续第二次 10002 心跳正常（会话未污染）", m02c && typeof m02c.t2i3me === "number" && m02c.t2i3me > 0, JSON.stringify(m02c));
} catch (e) {
  check("B5 live 执行", false, e && e.stack ? e.stack.split("\n")[0] : String(e));
} finally {
  try { client.close(); } catch {}
}

const failed = checks.filter((c) => !c.ok);
summary.live = {
  host, port, targetCounts: summary.targetCounts, checks,
  pass: failed.length === 0,
  failed: failed.length,
};
console.log(JSON.stringify(summary, null, 2));
if (outPath) {
  fs.writeFileSync(path.resolve(outPath), JSON.stringify(summary, null, 2) + "\n");
  console.error(`[b5] wrote ${path.resolve(outPath)}`);
}
process.exit(failed.length ? 1 : 0);
