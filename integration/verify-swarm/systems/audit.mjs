#!/usr/bin/env node
// verifier-2 独立业务协议审计（systems-core / battle / social / economy）。
// 独立实现帧/XOR/字段编解码（lib/codec.mjs），不 import private-server 的 codec。
// 流程：
//   1. 用 coverage-export 获取实际注册表（implemented/partial 的 id）。
//   2. 起 private-server（临时端口/数据目录），真实帧握手→登录→建角→进角→10003。
//   3. 重点 C 段业务写后读一致性、主城首轮、战斗、公会/好友/聊天/排行、抽卡/商店/活动/签到、支付。
//   4. B5 未注册 id / 坏帧后心跳。
//   5. 重启服务（A10）验证持久化。
//   6. 对每个已注册 id 发送按 c1tos2 构造的最小合法 payload，严格校验 s1toc2 回包。
// 用法：node audit.mjs [--http-port 18488] [--ws-port 19401]
import fs from "node:fs";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { AuditClient } from "./lib/client.mjs";
import { decodeFields, encodeFields, i64ToNumber, i64ToBigInt, hex } from "./lib/codec.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../../..");
const SERVER_DIR = path.join(ROOT, "private-server");
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(ROOT, ".."));
const LOG_DIR = path.join(__dirname, "logs");
const DATA_DIR = path.join(__dirname, "tmp-data");
const OUT_DIR = path.join(__dirname, "out");

const arg = (k, d) => {
  const i = process.argv.indexOf("--" + k);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const HTTP_PORT = Number(arg("http-port", "18488"));
const WS_PORT = Number(arg("ws-port", "19401"));
const HOST = "127.0.0.1";
const VER = "1.3.46";
const CHANNEL = "1023513_823";
const RUN = new Date().toISOString().replace(/[-:.TZ]/g, "").slice(0, 14);

fs.mkdirSync(LOG_DIR, { recursive: true });
fs.mkdirSync(OUT_DIR, { recursive: true });
// 只允许清理自己目录下的 tmp-data
const dataResolved = path.resolve(DATA_DIR);
if (!dataResolved.startsWith(path.resolve(__dirname) + path.sep)) throw new Error(`refusing to clean ${dataResolved}`);
fs.rmSync(dataResolved, { recursive: true, force: true });
fs.mkdirSync(dataResolved, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = {
  run: RUN,
  startedAt: new Date().toISOString(),
  url: `ws://${HOST}:${WS_PORT}/xkminirelease_1`,
  http: `http://${HOST}:${HTTP_PORT}`,
  checks: [],
  calls: [],
  sweep: [],
  persistence: {},
  serverLogs: [],
  stageErrors: [],
};
let checkSeq = 0;
function check(name, ok, detail = "") {
  checkSeq += 1;
  const rec = { n: checkSeq, name, ok: !!ok, detail: String(detail).slice(0, 2000), at: new Date().toISOString() };
  results.checks.push(rec);
  console.log(`${ok ? "PASS" : "FAIL"} ${name}${detail ? " :: " + String(detail).slice(0, 300) : ""}`);
  return !!ok;
}

function loadProto() {
  const raw = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "_meta", "xkpro.decoded.json"), "utf8"));
  return raw; // {c1tos2:{id:fields[]}, s1toc2:{...}}
}

// ---------- 独立配置解密（仅用于挑选合法测试参数） ----------
function decryptConfig(name) {
  const raw = fs.readFileSync(path.join(PROJECT_ROOT, "server_root", "config", name + ".bin"));
  const h = Buffer.from(raw.subarray(0, 4));
  for (let i = 0; i < 4; i++) h[i] ^= 40;
  const len = h.readUInt32LE(0);
  const body = Buffer.alloc(len);
  for (let i = 0; i < len; i++) body[i] = raw[4 + i] ^ [40, 18][i % 2];
  let text = body.toString("utf8");
  text = text.replace(/\u0000+$/g, "").trim();
  return JSON.parse(text);
}

// ---------- 最小合法 payload ----------
function minimalField(f) {
  switch (f.type) {
    case "string": return "t";
    case "int8": case "uint8": case "int16": case "uint16": case "int32": case "uint32": return 1;
    case "int64": return "0~1";
    case "array": return [];
    default: throw new Error(`unknown field type ${f.type}`);
  }
}
function minimalPayload(proto, id) {
  const fields = proto.c1tos2[String(id)];
  if (!fields) throw new Error(`id ${id} not in c1tos2`);
  const o = {};
  for (const f of fields) o[f.name] = minimalField(f);
  return o;
}

async function call(client, id, obj, timeoutMs = 1800) {
  const before = client.frames.length;
  const t0 = Date.now();
  let sendErr = null;
  try {
    client.dropUnconsumed?.(id);
    client.send(id, obj || {});
  } catch (e) {
    sendErr = e && e.message ? e.message : String(e);
  }
  let resp = null;
  let timeoutErr = null;
  if (!sendErr) {
    try { resp = await client.waitFor(id, timeoutMs); } catch (e) { timeoutErr = e.message; }
  }
  await sleep(12);
  const frames = client.frames.slice(before);
  const rec = {
    id, sent: !sendErr, sendErr, timeoutErr,
    response: resp ? { id: resp.id, msg: resp.msg, codecLen: resp.codecLen, extraBytes: resp.extraBytes } : null,
    pushIds: [...new Set(frames.filter((f) => f.id !== id).map((f) => f.id))],
    latencyMs: Date.now() - t0,
  };
  results.calls.push(rec);
  return { ...rec, rawResp: resp, frames };
}

// ---------- 服务器进程管理 ----------
const servers = [];
function startServer(tag) {
  const logFile = path.join(LOG_DIR, `server-${tag}-${RUN}.log`);
  const out = fs.createWriteStream(logFile, { flags: "a" });
  const proc = spawn(process.execPath, [
    "src/main.js",
    "--http-port", String(HTTP_PORT),
    "--ws-port", String(WS_PORT),
    "--data-dir", DATA_DIR,
    "--root", PROJECT_ROOT,
    "--host", HOST,
  ], {
    cwd: SERVER_DIR,
    env: { ...process.env, XK_WS_IDLE_MS: "900000", XK_WS_SWEEP_MS: "60000" },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const lines = [];
  const onChunk = (chunk) => {
    out.write(chunk);
    for (const line of chunk.toString("utf8").split("\n")) if (line.trim()) lines.push(line);
  };
  proc.stdout.on("data", onChunk);
  proc.stderr.on("data", onChunk);
  const rec = { tag, proc, lines, logFile, out, exitCode: null, signal: null };
  proc.on("exit", (code, signal) => { rec.exitCode = code; rec.signal = signal; });
  servers.push(rec);
  results.serverLogs.push({ tag, logFile });
  return rec;
}

async function waitReady(server, timeoutMs = 20000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (server.exitCode !== null) throw new Error(`server exited early code=${server.exitCode} log=${server.lines.slice(-10).join(" | ")}`);
    if (server.lines.some((l) => l.includes("ready"))) {
      try {
        const r = await fetch(`http://${HOST}:${HTTP_PORT}/health`, { signal: AbortSignal.timeout(1500) });
        if (r.ok) return true;
      } catch { /* retry */ }
    }
    await sleep(120);
  }
  throw new Error(`server not ready: ${server.lines.slice(-10).join(" | ")}`);
}

async function stopServer(server) {
  if (!server || server.exitCode !== null) return;
  const exited = new Promise((res) => server.proc.once("exit", res));
  try { server.proc.kill("SIGTERM"); } catch { /* ignore */ }
  const timer = setTimeout(() => { try { server.proc.kill("SIGKILL"); } catch { /* ignore */ } }, 5000);
  await Promise.race([exited, sleep(6000)]);
  clearTimeout(timer);
  await sleep(200);
  try { server.out.end(); } catch { /* ignore */ }
}

function serverAlive(server) {
  return server && server.exitCode === null;
}

function logErrorsSince(server, fromIndex) {
  const lines = server.lines.slice(fromIndex);
  return lines.filter((l) => /\[dispatch\] handler error|\[fatal\] uncaught|\[fatal\] rejection|\[fatal\]|TypeError|ReferenceError|RangeError/.test(l));
}

// ---------- 登录/进角 ----------
async function loginClient(client, uid, opts = {}) {
  const j = JSON.stringify({
    os: "windows",
    client_ori_version: VER,
    evtInfo: { share_id: 0, share_time: 0, is_new: 1 },
    client_id: "823",
    pid: "823",
    gid: "1023513",
    goodShow: 0,
    location: "Local",
  });
  const loginCall = await call(client, 10000, {
    p2l3atform: "web",
    s2e3rver_id: 1,
    a2c3count: uid,
    c2h3annel: CHANNEL,
    t2i3mestamp: Math.floor(Date.now() / 1000),
    t2o3ken: `local-token-${uid}`,
    c2l3ient_ver: VER,
    j2s3on: j,
    c2o3okie: "",
  }, 2500);
  if (!loginCall.rawResp) {
    return { ok: false, reason: `10000 no response: ${loginCall.timeoutErr || loginCall.sendErr}`, loginCall };
  }
  const loginMsg = loginCall.rawResp.msg;
  let pid = null;
  let players = loginMsg.p2l3ayer_list || [];
  if (players.length > 0) {
    pid = players[0].p2l3ayer_id;
  } else if (opts.create !== false) {
    const createCall = await call(client, 10004, {}, 2500);
    if (!createCall.rawResp) {
      return { ok: false, reason: `10004 no response: ${createCall.timeoutErr || createCall.sendErr}`, loginCall, createCall };
    }
    if (Number(createCall.rawResp.msg.c2o3de) !== 1) {
      return { ok: false, reason: `10004 failed: ${JSON.stringify(createCall.rawResp.msg)}`, loginCall, createCall };
    }
    pid = createCall.rawResp.msg.p2l3ayer_id;
    if (opts.onCreate) opts.onCreate(createCall);
  } else {
    return { ok: false, reason: "no player and create=false", loginCall };
  }
  if (Number(loginMsg.c2o3de) !== 1) {
    return { ok: false, reason: `10000 code=${loginMsg.c2o3de} msg=${loginMsg.m2s3g}`, loginCall };
  }
  if (pid == null) return { ok: false, reason: "no player id", loginCall };
  const enterCall = await call(client, 10005, { p2l3ayer_id: String(pid) }, 2500);
  if (!enterCall.rawResp) {
    return { ok: false, reason: `10005 no response: ${enterCall.timeoutErr || enterCall.sendErr}`, loginCall, enterCall };
  }
  let enterPush = null;
  try { enterPush = await client.waitFor(10003, 2500); } catch (e) { /* handled by caller */ }
  return {
    ok: Number(enterCall.rawResp.msg.c2o3de) === 1,
    reason: Number(enterCall.rawResp.msg.c2o3de) === 1 ? "" : JSON.stringify(enterCall.rawResp.msg),
    uid, pid, pidStr: String(pid),
    players, loginCall, enterCall, enterPush,
    loginMsg, enterMsg: enterCall.rawResp.msg,
  };
}

function findMsg(fields, name, pred) {
  return (fields || []).find((f) => f.name === name && (!pred || pred(f)));
}
const num = (v) => (typeof v === "string" && v.includes("~") ? i64ToNumber(v) : Number(v));

async function read11101(client) {
  const r = await call(client, 11101, {});
  if (!r.rawResp) return null;
  return r.rawResp.msg;
}
async function read11312(client, baseId) {
  const r = await call(client, 11312, { i2d: baseId });
  if (!r.rawResp) return null;
  const items = r.rawResp.msg.items || [];
  return items.reduce((s, it) => s + Number(it.v || 0), 0);
}
async function readBagForBase(client, baseId) {
  for (let type = 1; type <= 7; type++) {
    const r = await call(client, 11301, { t2y3pe: type });
    if (!r.rawResp) continue;
    const list = r.rawResp.msg.l2i3st || [];
    for (const it of list) {
      if (Number(it.b2a3se_id) === Number(baseId)) return { type, item: it, list };
    }
  }
  return null;
}

async function main() {
  const proto = loadProto();
  check("B0 protocol table loaded", proto.c1tos2 && proto.s1toc2, `c1tos2=${Object.keys(proto.c1tos2).length} s1toc2=${Object.keys(proto.s1toc2).length}`);

  // ---------- 0. 实际注册表 ----------
  const coverageOut = path.join(__dirname, "coverage-live.json");
  const cov = spawnSync(process.execPath, ["src/tools/coverage-export.js", "--out", coverageOut], {
    cwd: SERVER_DIR, encoding: "utf8", timeout: 120000,
  });
  if (cov.status !== 0) {
    results.stageErrors.push({ stage: "coverage-export", code: cov.status, stderr: cov.stderr, stdout: cov.stdout });
  }
  check("B0 coverage-export ran", cov.status === 0, `exit=${cov.status} ${String(cov.stderr || "").trim().split("\n").pop()}`);
  const coverage = JSON.parse(fs.readFileSync(coverageOut, "utf8"));
  const registeredRows = coverage.protocols.filter((p) => p.registered);
  results.coverage = {
    generatedAt: coverage.generatedAt,
    counts: coverage.counts,
    registration: coverage.registration,
    registeredIds: registeredRows.map((p) => p.id),
    registeredByStatus: registeredRows.reduce((m, p) => { m[p.status] = (m[p.status] || 0) + 1; return m; }, {}),
  };
  const wsAuthRows = coverage.protocols.filter((p) => p.wsAuth && !p.registered);
  check("B0 registry matches implemented+partial", registeredRows.length + wsAuthRows.length === coverage.counts.implementedOrPartial,
    `registered=${registeredRows.length} wsAuth=${wsAuthRows.length} implementedOrPartial=${coverage.counts.implementedOrPartial} status=${JSON.stringify(coverage.counts.byStatus)}`);

  // ---------- 1. 起服务 ----------
  let server = startServer("run1");
  await waitReady(server);
  check("A2 server started (non-default ports)", serverAlive(server), `http=${HTTP_PORT} ws=${WS_PORT} data=${DATA_DIR} log=${server.logFile}`);

  const uid = `verify2-${Date.now()}`;
  const client = new AuditClient({ url: results.url, proto, label: "primary" });
  const hs = await client.open();
  check("A5 10006 handshake (key=1 first frame)", !!hs && hs.id === 10006 && hs.msg.s2e3q === 39 && hs.msg.k2e3y === 22,
    `handshake=${JSON.stringify(hs && hs.msg)} key=${client.key} seq=${client.seq}`);
  check("A5 s2e3q=39 first C→S frame uses seq 39 (auto 10002)",
    client.handshake?.seq === 39 && client.sent[0]?.id === 10002 && client.sent[0]?.seq === 39,
    `handshakeSeq=${client.handshake?.seq} first=${JSON.stringify(client.sent[0] && { id: client.sent[0].id, seq: client.sent[0].seq })} seqNow=${client.seq}`);
  let pingResp = null;
  try { pingResp = await client.waitFor(10002, 2500); } catch (e) { /* check below */ }
  check("A6 10002 heartbeat", !!pingResp && typeof pingResp.msg.t2i3me === "number", pingResp ? JSON.stringify(pingResp.msg) : "no response");

  const login = await loginClient(client, uid);
  check("A6 10000 login", !!login.ok && login.loginMsg.c2o3de === 1 && login.loginMsg.c2l3ient_ver === "93",
    `code=${login.loginMsg?.c2o3de} ver=${login.loginMsg?.c2l3ient_ver} list=${(login.loginMsg?.p2l3ayer_list || []).length} reason=${login.reason}`);
  results.uid = uid;
  results.playerId = login.pid;
  check("A6 10004 create/10005 enter", !!login.ok, `pid=${login.pid} playerId=${i64ToNumber(login.pidStr)}`);
  check("A6 10003 enter push", !!login.enterPush && login.enterPush.id === 10003 && typeof login.enterPush.msg.t2i3me === "number" && typeof login.enterPush.msg.o2p3en_time === "number",
    login.enterPush ? JSON.stringify(login.enterPush.msg) : "no 10003");
  if (!login.ok) throw new Error(`cannot enter game: ${login.reason}`);

  // 初始化数据（首次 ensure）
  await read11101(client);
  await call(client, 11301, { t2y3pe: 2 });
  await call(client, 11401, {});
  await call(client, 16100, {});

  // ---------- 2. C1 主城首轮 ----------
  const mainRoundIds = [16800, 16850, 18101, 18102, 18117, 18121, 18128, 18134, 23100];
  for (const id of mainRoundIds) {
    const r = await call(client, id, minimalPayload(proto, id), 2000);
    check(`C1 main-city ${id} legal response`, !!r.rawResp, r.rawResp
      ? `codecLen=${r.rawResp.codecLen} extra=${r.rawResp.extraBytes} code=${r.rawResp.msg.c2o3de ?? r.rawResp.msg.code ?? "-"}`
      : `no response (${r.timeoutErr || r.sendErr})`);
  }

  // ---------- 3. C2 背包/货币/任务/邮件/英雄 写+读 ----------
  {
    // bag read + use
    const bag = await readBagForBase(client, 30110101);
    check("C2 bag read (11301) finds starter chest", !!bag, bag ? `type=${bag.type} uid=${bag.item.i2d} num=${bag.item.n2u3m}` : "not found");
    let bagOk = false;
    let bagDetail = "not attempted";
    if (bag) {
      const before = await read11312(client, 30110101);
      const use = await call(client, 11305, { t2y3pe: bag.type, i2d: Number(bag.item.i2d), n2u3m: 1, a2r3gs: [] }, 2000);
      const after = await read11312(client, 30110101);
      bagOk = !!(use.rawResp && Number(use.rawResp.msg.c2o3de) === 1 && before !== null && after === before - 1);
      bagDetail = `use code=${use.rawResp?.msg.c2o3de} msg=${use.rawResp?.msg.m2s3g} count ${before}->${after}`;
    }
    check("C2 bag write+read (11305 use → 11312 count -1)", bagOk, bagDetail);
  }
  {
    // mail claim changes currency; read 11101 before/after
    const beforeInfo = await read11101(client);
    const beforeGold = Number(beforeInfo?.g2o3ld ?? 0);
    const mailBefore = await call(client, 11401, {});
    const mails = mailBefore.rawResp?.msg.m2a3ils || [];
    const m1 = mails.find((m) => String(m.i2d) === "m1");
    check("C2 mail read (11401) has m1", !!m1, `mails=${mails.map((m) => m.i2d + ":" + m.c2o3llect_status).join(",")}`);
    const claim = await call(client, 11404, { t2y3pe: 0, i2d3s: [{ i2d: "m1" }] }, 2000);
    const afterInfo = await read11101(client);
    const afterGold = Number(afterInfo?.g2o3ld ?? 0);
    const mailAfter = await call(client, 11401, {});
    const m1After = (mailAfter.rawResp?.msg.m2a3ils || []).find((m) => String(m.i2d) === "m1");
    const claimed = claim.rawResp?.msg.i2d3s?.some((x) => String(x.i2d) === "m1");
    check("C2 currency write+read (11404 mail asset → 11101 g2o3ld +200)", claimed && afterGold === beforeGold + 200,
      `claimed=${claimed} gold ${beforeGold}->${afterGold}`);
    check("C2 mail write+read (11404 → 11401 collect_status=1)", !!m1After && Number(m1After.c2o3llect_status) === 1,
      `m1 collect=${m1After?.c2o3llect_status}`);
  }
  {
    const before = await call(client, 16100, {});
    const beforeActive = Number(before.rawResp?.msg.a2c3tive ?? 0);
    const rows = before.rawResp?.msg.d2a3ily_list || [];
    const claimable = rows.filter((r) => Number(r.i2s3_get) === 0 && Number(r.n2u3m) >= 1);
    const claim = await call(client, 16101, { t2y3pe: 1, o2n3e_key: 1, i2d3s: [] }, 2000);
    const after = await call(client, 16100, {});
    const afterActive = Number(after.rawResp?.msg.a2c3tive ?? 0);
    const claimedCount = (after.rawResp?.msg.d2a3ily_list || []).filter((r) => Number(r.i2s3_get) === 1).length;
    check("C2 task write+read (16101 claim → 16100 active/i2s3_get)",
      !!claim.rawResp && Number(claim.rawResp.msg.c2o3de) === 1 && afterActive > beforeActive,
      `claimable_before=${claimable.length} code=${claim.rawResp?.msg.c2o3de} msg=${claim.rawResp?.msg.m2s3g} active ${beforeActive}->${afterActive} claimedRows=${claimedCount}`);
    const guide = await call(client, 16030, {});
    check("C2 task guide read (16030)", !!guide.rawResp, guide.rawResp ? `tasks=${guide.rawResp.msg.task_list?.length}` : "no response");
  }
  {
    const list = await call(client, 12000, {});
    const heroes = list.rawResp?.msg.l2i3st || [];
    let ok = false;
    let detail = "no hero";
    if (heroes.length) {
      const h = heroes[0];
      const beforeLevel = Number(h.l2e3vel);
      const up = await call(client, 12003, { i2d: Number(h.i2d), c2o3unt: 1, force: 1 }, 2000);
      const detailResp = await call(client, 12001, { i2d: Number(h.i2d) });
      const afterLevel = Number(detailResp.rawResp?.msg.l2e3vel);
      ok = !!up.rawResp && Number(up.rawResp.msg.c2o3de) === 1 && afterLevel === beforeLevel + 1;
      detail = `hero=${h.i2d} code=${up.rawResp?.msg.c2o3de} msg=${up.rawResp?.msg.m2s3g} level ${beforeLevel}->${afterLevel}`;
    }
    check("C2 hero write+read (12003 level up → 12001 level +1)", ok, detail);
  }

  // ---------- 4. C3 战斗发起+结算 ----------
  {
    const listBefore = await call(client, 16800, {});
    const types = listBefore.rawResp?.msg.p2a3ss_list || [];
    const dun = types.find((t) => Number(t.d2u3n_id) === 101) || types[0];
    const dungeonId = Number(dun?.d2u3n_id ?? 101);
    const dcfg = decryptConfig("d4a5ily_dungeon_cfg");
    const firstGuard = Object.values(dcfg["2"]).filter((g) => Number(g.d2u3n_id) === dungeonId).map((g) => Number(g.g2u3ard)).sort((a, b) => a - b)[0];
    const start = await call(client, 16802, { d2u3n_id: dungeonId, g2u3ard: firstGuard, trial_list: [], is_battle_skip: 1 }, 2500);
    // 找到 16802 之后（或同批）的 16803 结算推送
    let settle = null;
    try { settle = await client.waitFor(16803, 1500); } catch { /* check below */ }
    if (!settle) settle = start.frames.find((f) => f.id === 16803) || null;
    check("C3 battle start (16802) accepted", !!start.rawResp && Number(start.rawResp.msg.c2o3de) === 1,
      `dungeon=${dungeonId} guard=${firstGuard} code=${start.rawResp?.msg.c2o3de} msg=${start.rawResp?.msg.m2s3g} push16803=${!!settle}`);
    check("C3 battle settlement push 16803", !!settle && Number(settle.msg.r2e3sult) === 1,
      settle ? `result=${settle.msg.r2e3sult} guard=${settle.msg.g2u3ard} skip=${settle.msg.is_battle_skip}` : "no 16803 push");
    const guard = start.rawResp?.msg.g2u3ard ?? firstGuard;
    const claim = await call(client, 16805, { d2u3n_id: dungeonId, g2u3ard: guard }, 2000);
    check("C3 battle reward claim (16805)", !!claim.rawResp && Number(claim.rawResp.msg.c2o3de) === 1,
      `guard=${guard} code=${claim.rawResp?.msg.c2o3de} msg=${claim.rawResp?.msg.m2s3g}`);
    const listAfter = await call(client, 16800, {});
    const dunAfter = (listAfter.rawResp?.msg.p2a3ss_list || []).find((t) => Number(t.d2u3n_id) === dungeonId);
    check("C3 battle write persisted in 16800", !!dunAfter && Number(dunAfter.b2a3ttle_times) >= 1,
      `battle_times=${dunAfter?.b2a3ttle_times} guard=${dunAfter?.g2u3ard} reward=${JSON.stringify(dunAfter?.r2e3ward)}`);

    // arena
    const arena = await call(client, 21600, {});
    const enemies = arena.rawResp?.msg.e2n3emy_list || [];
    if (enemies.length) {
      const atk = await call(client, 21601, { i2n3dex: Number(enemies[0].i2n3dex ?? 1) }, 2500);
      const settle21609 = await client.waitFor(21609, 1200).catch(() => null);
      check("C3 arena challenge (21601) + settlement", !!atk.rawResp && Number(atk.rawResp.msg.c2o3de) === 1,
        `index=${enemies[0].i2n3dex} code=${atk.rawResp?.msg.c2o3de} msg=${atk.rawResp?.msg.m2s3g} push21609=${!!settle21609}`);
    } else {
      check("C3 arena challenge (21601) setup", false, "21600 returned no enemy_list");
    }
  }

  // ---------- 5. C4 公会/好友/聊天/排行 ----------
  let guildId = null;
  let friendClient = null;
  let friendPid = null;
  {
    const gname = `V2公会${String(Date.now()).slice(-6)}`;
    const create = await call(client, 15303, { n2a3me: gname, b2o3ard: "verify2", f2l3ag_id: 1, l2e3v: 1, t2y3pe: 1 }, 2500);
    check("C4 guild create (15303)", !!create.rawResp && Number(create.rawResp.msg.r2e3s) === 1,
      `code=${create.rawResp?.msg.r2e3s} msg=${create.rawResp?.msg.m2s3g} name=${gname}`);
    const info = await call(client, 15300, {});
    guildId = info.rawResp?.msg.g2u3ild_id;
    check("C4 guild read (15300)", !!guildId && Number(i64ToNumber(guildId)) > 0 && info.rawResp.msg.n2a3me === gname,
      `guild_id=${guildId} name=${info.rawResp?.msg.n2a3me} members=${info.rawResp?.msg.m2e3m_num}`);
    const members = await call(client, 15301, { g2u3ild_id: 0 });
    const memberIds = (members.rawResp?.msg.m2e3mbers || []).map((m) => i64ToNumber(m.p2l3ayer_id));
    check("C4 guild member read contains player", memberIds.includes(i64ToNumber(login.pidStr)),
      `members=${memberIds.join(",")} player=${i64ToNumber(login.pidStr)}`);
    const glist = await call(client, 15306, minimalPayload(proto, 15306));
    check("C4 guild list (15306)", !!glist.rawResp, `count=${glist.rawResp?.msg.g2u3ild_list?.length}`);
  }
  {
    // 第二个角色（好友目标）
    friendClient = new AuditClient({ url: results.url, proto, label: "second" });
    await friendClient.open();
    await friendClient.waitFor(10002, 2000).catch(() => null);
    const fuid = `verify2-friend-${Date.now()}`;
    const fl = await loginClient(friendClient, fuid);
    friendPid = fl.pid;
    check("C4 second account/player login+enter", !!fl.ok, `uid=${fuid} pid=${friendPid}`);
    if (fl.ok) {
      const apply = await call(client, 15002, { p2l3ayer_id: String(friendPid) }, 2000);
      const apps = await call(friendClient, 15005, {});
      const appIds = (apps.rawResp?.msg.l2i3st || []).map((x) => i64ToNumber(x.p2l3ayer_id));
      check("C4 friend apply+read (15002 → 15005 on target)",
        !!apply.rawResp && Number(apply.rawResp.msg.c2o3de) === 1 && appIds.includes(i64ToNumber(login.pidStr)),
        `applyCode=${apply.rawResp?.msg.c2o3de} targetApplications=${appIds.join(",")}`);
      const accept = await call(friendClient, 15006, { p2l3ayer_id: login.pidStr, t2y3pe: 1 }, 2000);
      const friends = await call(client, 15000, {});
      const friendIds = (friends.rawResp?.msg.l2i3st || []).map((x) => i64ToNumber(x.p2l3ayer_id));
      check("C4 friend accept+list consistent (15006 → 15000)",
        !!accept.rawResp && Number(accept.rawResp.msg.c2o3de) === 1 && friendIds.includes(i64ToNumber(String(friendPid))),
        `acceptCode=${accept.rawResp?.msg.c2o3de} friendIds=${friendIds.join(",")} expected=${i64ToNumber(String(friendPid))}`);
    }
  }
  {
    const text = `verify2-chat-${Date.now()}`;
    const send = await call(client, 11601, { c2h3annel: 0, t2a3r_player_id: "0~0", t2a3r_srv_id: 0, m2s3g: text }, 2000);
    const push11606 = await client.waitFor(11606, 1200).catch(() => null);
    const hist = await call(client, 11602, {});
    const found = (hist.rawResp?.msg.m2s3g_list || []).some((m) => m.m2s3g === text);
    check("C4 chat write+read (11601 → 11606 push → 11602 history)",
      !!send.rawResp && Number(send.rawResp.msg.c2o3de) === 1 && found,
      `code=${send.rawResp?.msg.c2o3de} push11606=${!!push11606} historyFound=${found}`);
  }
  {
    const pRank = await call(client, 15611, { i2s3_self: 1 });
    const gRank = await call(client, 15651, {});
    const guildRanked = (gRank.rawResp?.msg.l2i3st || []).some((g) => Number(i64ToNumber(g.g2u3ild_id)) === Number(i64ToNumber(guildId || "0~0")));
    check("C4 rank read (15611 player / 15651 guild)",
      !!pRank.rawResp && !!gRank.rawResp && guildRanked,
      `players=${pRank.rawResp?.msg.m2e3m_list?.length} guildList=${gRank.rawResp?.msg.l2i3st?.length} includesOwnGuild=${guildRanked}`);
  }

  // ---------- 6. C5 签到/商店/抽卡/活动 写后数据变化 ----------
  {
    const infoBefore = await call(client, 11800, {});
    const totalBefore = Number(infoBefore.rawResp?.msg.t2o3tal_day ?? 0);
    const claim = await call(client, 11801, { i2d: 101, t2y3pe: 0 }, 2000);
    const infoAfter = await call(client, 11800, {});
    const totalAfter = Number(infoAfter.rawResp?.msg.t2o3tal_day ?? 0);
    check("C5 sign claim+read (11801 → 11800 total_day +1)",
      !!claim.rawResp && Number(claim.rawResp.msg.c2o3de) === 1 && totalAfter === totalBefore + 1,
      `code=${claim.rawResp?.msg.c2o3de} msg=${claim.rawResp?.msg.m2s3g} total_day ${totalBefore}->${totalAfter}`);
    const signBagCount = await read11312(client, 20110101);
    check("C2/C5 sign reward item 20110101 visible in core bag (11312)",
      signBagCount > 0, `s4i5gn_cfg day1 reward {20110101,100}; core bag count=${signBagCount}`);
    const eightBefore = await call(client, 11803, {});
    const ec = await call(client, 11804, { d2a3y: 1 }, 2000);
    const eightAfter = await call(client, 11803, {});
    const hasDay1 = (eightAfter.rawResp?.msg.r2e3ward || []).some((d) => Number(d.d2a3y) === 1);
    check("C5 eight-day sign write+read (11804 → 11803)",
      !!ec.rawResp && Number(ec.rawResp.msg.c2o3de) === 1 && hasDay1,
      `code=${ec.rawResp?.msg.c2o3de} msg=${ec.rawResp?.msg.m2s3g} day1InList=${hasDay1}`);
  }
  {
    const before = await call(client, 23131, {});
    const bg = (before.rawResp?.msg.l2i3st || []).find((g) => Number(g.i2d) === 1001);
    const goldBefore = Number((await read11101(client))?.g2o3ld ?? 0);
    const buy = await call(client, 23132, { i2d: 1001 }, 2000);
    const after = await call(client, 23131, {});
    const ag = (after.rawResp?.msg.l2i3st || []).find((g) => Number(g.i2d) === 1001);
    const goldAfter = Number((await read11101(client))?.g2o3ld ?? 0);
    const shopBagCount = await read11312(client, 20210100);
    check("C5 shop buy+read (23132 daily gift 1001 → 23131 buy_times=1)",
      !!buy.rawResp && Number(buy.rawResp.msg.c2o3de) === 1 && Number(ag?.b2u3y_times) === 1,
      `before=${bg?.b2u3y_times} code=${buy.rawResp?.msg.c2o3de} after=${ag?.b2u3y_times}`);
    check("C2/C5 shop reward visible in core wallet/bag",
      goldAfter === goldBefore + 20 || shopBagCount > 0,
      `gift1001 reward {1,20},{20210100,1}; g2o3ld ${goldBefore}->${goldAfter}; core bag 20210100=${shopBagCount}`);
  }
  {
    const before = await call(client, 23454, { a2c3tivity_id: 0 });
    const tBefore = Number(before.rawResp?.msg.t2o3day_times ?? 0);
    const ticketBefore = await read11312(client, 20210600);
    const draw = await call(client, 23455, { t2i3mes: 1, a2c3tivity_id: 0 }, 2500);
    const after = await call(client, 23454, { a2c3tivity_id: 0 });
    const tAfter = Number(after.rawResp?.msg.t2o3day_times ?? 0);
    const ticketAfter = await read11312(client, 20210600);
    check("C5 gacha write+read (23455 single draw → 23454 today_times +1)",
      !!draw.rawResp && Number(draw.rawResp.msg.c2o3de) === 1 && tAfter === tBefore + 1,
      `code=${draw.rawResp?.msg.c2o3de} msg=${draw.rawResp?.msg.m2s3g} times ${tBefore}->${tAfter}`);
    check("C2/C5 gacha consumes visible bag item 20210600",
      ticketBefore >= 1 && ticketAfter === ticketBefore - 1,
      `20210600 core bag count ${ticketBefore}->${ticketAfter}; economy state INITIAL_ITEMS has 100 but core bag has 0`);
  }
  {
    const before = await call(client, 18101, {});
    const enter = await call(client, 18104, { layer: 1, use_item: 0 }, 2000);
    const after = await call(client, 18101, {});
    const layerBefore = Number(before.rawResp?.msg.layer ?? 0);
    const layerAfter = Number(after.rawResp?.msg.layer ?? 0);
    check("C5 activity write+read (18104 enter layer 1 → 18101 layer/status)",
      !!enter.rawResp && Number(enter.rawResp.msg.code) === 1 && layerAfter === 1,
      `code=${enter.rawResp?.msg.code} msg=${enter.rawResp?.msg.msg} layer ${layerBefore}->${layerAfter}`);
  }

  // ---------- 7. C6 上报类（宿主 shim）+ C7 支付 ----------
  {
    // 上报类在 systems 的 C→S 里没有独立语义协议（由 host shim bl.reportScene / SQSDK.dataReport 承担）
    const { createShim } = await import(path.join(ROOT, "local-host", "shim", "index.js"));
    const storage = new Map();
    const localStorage = {
      getItem: (k) => (storage.has(String(k)) ? storage.get(String(k)) : null),
      setItem: (k, v) => storage.set(String(k), String(v)),
      removeItem: (k) => storage.delete(String(k)),
      clear: () => storage.clear(),
      get length() { return storage.size; },
      key: (i) => [...storage.keys()][i] ?? null,
    };
    const location = { href: "http://127.0.0.1:8088/", origin: "http://127.0.0.1:8088", protocol: "http:", host: "127.0.0.1:8088", hostname: "127.0.0.1", port: "8088", pathname: "/", search: "", hash: "" };
    const shim = createShim({ window: { localStorage, location }, localStorage, location, log: () => {} });
    const reportCalls = [];
    shim.bl.reportScene({ sceneId: 7, costTime: 1, success: (r) => reportCalls.push(r), fail: () => reportCalls.push({ fail: true }) });
    const sdkCalls = [];
    shim.SQSDK.dataReport({ event: "verify2" }, (r) => sdkCalls.push(r), () => sdkCalls.push({ fail: true }));
    check("C6 report-class host APIs return success (bl.reportScene / SQSDK.dataReport)",
      reportCalls.length === 1 && reportCalls[0]?.errMsg === "reportScene:ok" && sdkCalls.length === 1 && sdkCalls[0]?.state === 0,
      `reportCalls=${JSON.stringify(reportCalls)} sdkCalls=${JSON.stringify(sdkCalls)} __reports=${shim.__reports.length}`);
    results.reportHostShim = { reportCalls, sdkCalls, records: shim.__reports.length };
  }
  {
    const t0 = Date.now();
    const r1 = await call(client, 11117, { c2h3arge_id: 1001 }, 1500);
    const r2 = await call(client, 11122, { c2h3arge_id: 1001, c2o3upon_id: 0, m2o3ney_type: "t" }, 1500);
    const r3 = await call(client, 21100, {}, 1500);
    const elapsed = Date.now() - t0;
    check("C7 payment protocols respond without hanging (11117/11122/21100)",
      !!r1.rawResp && !!r2.rawResp && !!r3.rawResp && elapsed < 3000 &&
      Number(r1.rawResp.msg.c2o3de) === 0 && Number(r2.rawResp.msg.c2o3de) === 0 && Number(r3.rawResp.msg.c2o3de) === 1,
      `codes=${r1.rawResp?.msg.c2o3de}/${r2.rawResp?.msg.c2o3de}/${r3.rawResp?.msg.c2o3de} elapsed=${elapsed}ms msg=${r1.rawResp?.msg.m2s3g}`);
  }

  // ---------- 8. B5 未注册 / 坏帧不影响心跳 ----------
  {
    const unregWithS = 18310; // 未注册，有 s1toc2
    check("B5 target unregistered-with-schema not registered", !registeredRows.some((p) => p.id === unregWithS));
    const stub = await call(client, unregWithS, minimalPayload(proto, unregWithS), 1500);
    check("B5 unregistered id with response schema gets stub reply", !!stub.rawResp,
      `codecLen=${stub.rawResp?.codecLen} extra=${stub.rawResp?.extraBytes} msg=${stub.rawResp ? JSON.stringify(stub.rawResp.msg).slice(0, 120) : stub.timeoutErr}`);

    const csOnly = 11603; // 未注册且无 s1toc2
    check("B5 target cs-only id unhandled & not registered",
      !registeredRows.some((p) => p.id === csOnly) && !proto.s1toc2[String(csOnly)]);
    const csBefore = client.frames.length;
    try { client.dropUnconsumed?.(csOnly); client.send(csOnly, minimalPayload(proto, csOnly)); } catch (e) { results.stageErrors.push({ stage: "B5 csOnly send", message: e.message }); }
    await sleep(300);
    const csFrames = client.framesSince(csBefore).filter((f) => f.id === csOnly);
    check("B5 unregistered cs-only id sends no reply", csFrames.length === 0, `replies=${csFrames.length}`);

    // 坏帧：短帧、随机、未在 c1tos2 的 id、文本帧
    const badBefore = client.frames.length;
    const logBeforeBad = server.lines.length;
    client.sendRaw(Buffer.from([1, 2, 3]));
    client.sendRaw(Buffer.alloc(40, 0x5a));
    client.sendText("not-a-binary-frame");
    try { client.dropUnconsumed?.(9999); client.send(9999, {}) } catch (e) { /* id 9999 不在 c1tos2，真实客户端也不会发；用 raw 帧替代 */ }
    // 手工构造 id=9999 的 C→S 帧（不在协议表），payload 为空
    {
      const { buildCSFrame } = await import("./lib/codec.mjs");
      const frame = buildCSFrame(9999, Buffer.alloc(0), client.key, client.seq, client.le);
      client.seq = client.seq >= 127 ? 0 : client.seq + 1;
      client.sendRaw(frame);
    }
    await sleep(350);
    const alive = serverAlive(server);
    let ping = null;
    try {
      client.dropUnconsumed?.(10002);
      client.send(10002, {});
      ping = await client.waitFor(10002, 2000);
    } catch (e) { /* check */ }
    const badLogs = logErrorsSince(server, logBeforeBad);
    const unexpectedBadLogs = badLogs.filter((l) => /handler error|fatal/.test(l));
    check("B5 bad frames/id do not crash server; heartbeat still works",
      alive && !!ping && typeof ping.msg.t2i3me === "number" && unexpectedBadLogs.length === 0,
      `alive=${alive} ping=${ping ? ping.msg.t2i3me : "none"} badLogs=${badLogs.map((l) => l.slice(0, 140)).join(" || ").slice(0, 500)}`);
    results.b5BadFrames = { badLogs, framesAfter: client.framesSince(badBefore).map((f) => f.id) };
  }

  // ---------- 9. A10 持久化（写后重启读一致） ----------
  const beforeRestart = {};
  {
    const heroList = await call(client, 12000, {});
    const hero = (heroList.rawResp?.msg.l2i3st || [])[0];
    beforeRestart.heroId = hero ? Number(hero.i2d) : null;
    beforeRestart.heroLevel = hero ? Number(hero.l2e3vel) : null;
    beforeRestart.item20110101 = await read11312(client, 20110101);
    beforeRestart.chest30110101 = await read11312(client, 30110101);
    const info = await read11101(client);
    beforeRestart.gold = Number(info?.g2o3ld ?? 0);
    const ginfo = await call(client, 15300, {});
    beforeRestart.guildId = ginfo.rawResp?.msg.g2u3ild_id ?? null;
    beforeRestart.guildName = ginfo.rawResp?.msg.n2a3me ?? null;
    const seven = await call(client, 11800, {});
    beforeRestart.signTotalDay = Number(seven.rawResp?.msg.t2o3tal_day ?? 0);
    results.persistence.before = beforeRestart;
    check("A10 persistence baseline captured",
      beforeRestart.heroLevel != null && beforeRestart.chest30110101 != null && beforeRestart.guildId != null,
      JSON.stringify(beforeRestart));
  }
  results.client1DecodeErrors = client.decodeErrors;
  results.client1UnknownIds = client.unknownIds;
  await client.close();
  if (friendClient) await friendClient.close();
  await stopServer(server);
  check("A10 server stopped for restart", !serverAlive(server), `exit=${server.exitCode} signal=${server.signal}`);

  server = startServer("run2");
  await waitReady(server);
  const client2 = new AuditClient({ url: results.url, proto, label: "after-restart" });
  const hs2 = await client2.open();
  check("A10 restarted server handshake", !!hs2 && hs2.id === 10006, JSON.stringify(hs2 && hs2.msg));
  await client2.waitFor(10002, 2000).catch(() => null);
  const login2 = await loginClient(client2, uid);
  check("A10 restart: 10000 player list still contains role",
    !!login2.ok && (login2.loginMsg.p2l3ayer_list || []).some((p) => i64ToNumber(p.p2l3ayer_id) === i64ToNumber(login.pidStr)),
    `uid=${uid} players=${JSON.stringify(login2.loginMsg?.p2l3ayer_list)}`);
  if (!login2.ok) throw new Error(`login after restart failed: ${login2.reason}`);
  {
    const him = await call(client2, 12001, { i2d: beforeRestart.heroId });
    const item = await read11312(client2, 20110101);
    const info = await read11101(client2);
    const guild = await call(client2, 15300, {});
    const seven = await call(client2, 11800, {});
    const after = {
      heroLevel: Number(him.rawResp?.msg.l2e3vel),
      item20110101: item,
      chest30110101: await read11312(client2, 30110101),
      gold: Number(info?.g2o3ld ?? 0),
      guildId: guild.rawResp?.msg.g2u3ild_id ?? null,
      guildName: guild.rawResp?.msg.n2a3me ?? null,
      signTotalDay: Number(seven.rawResp?.msg.t2o3tal_day ?? 0),
    };
    results.persistence.after = after;
    check("A10 restart: hero level persisted", after.heroLevel === beforeRestart.heroLevel, `hero ${beforeRestart.heroLevel} -> ${after.heroLevel}`);
    check("A10 restart: bag item count persisted (30110101 chest used once)", after.chest30110101 === beforeRestart.chest30110101, `count ${beforeRestart.chest30110101} -> ${after.chest30110101}`);
    check("A10 restart: currency persisted", after.gold === beforeRestart.gold, `g2o3ld ${beforeRestart.gold} -> ${after.gold}`);
    check("A10 restart: guild persisted", after.guildId === beforeRestart.guildId && after.guildName === beforeRestart.guildName, `guild ${beforeRestart.guildName}/${beforeRestart.guildId} -> ${after.guildName}/${after.guildId}`);
    check("A10 restart: sign state persisted", after.signTotalDay === beforeRestart.signTotalDay, `total_day ${beforeRestart.signTotalDay} -> ${after.signTotalDay}`);
  }

  // ---------- 10. 全量已注册 id sweep ----------
  {
    const sorted = [...registeredRows].sort((a, b) => a.id - b.id);
    const sweepStart = Date.now();
    const logStart = server.lines.length;
    const decodeErrStart = client2.decodeErrors.length;
    let aborted = null;
    for (const row of sorted) {
      if (!serverAlive(server)) { aborted = `server exited at id ${row.id}`; break; }
      const before = client2.frames.length;
      const t0 = Date.now();
      let sent = false;
      let sendErr = null;
      try {
        const payload = minimalPayload(proto, row.id);
        client2.dropUnconsumed?.(row.id);
        client2.send(row.id, payload);
        sent = true;
      } catch (e) {
        sendErr = e && e.message ? e.message : String(e);
      }
      let resp = null;
      let timeoutErr = null;
      if (sent) {
        try { resp = await client2.waitFor(row.id, 450); } catch (e) { timeoutErr = e.message; }
      }
      const frames = client2.frames.slice(before);
      const pushes = [...new Set(frames.filter((f) => f.id !== row.id).map((f) => f.id))];
      const code = resp ? (resp.msg.c2o3de ?? resp.msg.code ?? resp.msg.r2e3s ?? resp.msg.res ?? null) : null;
      const entry = {
        id: row.id,
        status: row.status,
        group: row.group,
        path: row.path,
        note: row.note,
        hasResponseSchema: row.hasResponseSchema,
        sent,
        sendErr,
        response: !!resp,
        timeout: !!timeoutErr,
        code,
        msg: resp ? (resp.msg.m2s3g ?? resp.msg.msg ?? "") : (timeoutErr || ""),
        pushes,
        latencyMs: Date.now() - t0,
      };
      results.sweep.push(entry);
      if (!resp) {
        check(`B4 sweep id ${row.id} (${row.status}, ${row.path})`, false, `no legal decodable response: ${timeoutErr || sendErr} pushes=${pushes.join(",")}`);
      }
    }
    const sweepMs = Date.now() - sweepStart;
    const noResp = results.sweep.filter((e) => !e.response);
    const decodeErrors = client2.decodeErrors.slice(decodeErrStart);
    const handlerErrors = server.lines.slice(logStart).filter((l) => /\[dispatch\] handler error|\[fatal\]/.test(l));
    check("B4 all registered ids received legal decodable reply",
      !aborted && noResp.length === 0,
      `registered=${sorted.length} sweepMs=${sweepMs} noResponse=${noResp.length} ${noResp.slice(0, 20).map((e) => e.id + ":" + (e.msg || "")).join(" | ")}`);
    check("B4 sweep decode errors", decodeErrors.length === 0,
      `decodeErrors=${decodeErrors.length} ${decodeErrors.slice(0, 5).map((e) => e.kind + ":" + (e.id ?? "") + ":" + (e.message || "")).join(" || ")}`);
    check("B4 sweep no handler exceptions/fatal", handlerErrors.length === 0,
      `handlerErrors=${handlerErrors.length} ${handlerErrors.slice(0, 5).map((l) => l.slice(0, 200)).join(" || ")}`);
    results.sweepSummary = {
      total: sorted.length,
      responded: results.sweep.filter((e) => e.response).length,
      noResponseIds: noResp.map((e) => e.id),
      pushOnlyOrEmpty: results.sweep.filter((e) => e.response && !e.msg).length,
      sweepMs,
      aborted,
      decodeErrors,
      handlerErrors,
      statusDistribution: sorted.reduce((m, r) => { m[r.status] = (m[r.status] || 0) + 1; return m; }, {}),
      groupDistribution: sorted.reduce((m, r) => { m[r.group] = (m[r.group] || 0) + 1; return m; }, {}),
      pathDistribution: sorted.reduce((m, r) => { m[r.path] = (m[r.path] || 0) + 1; return m; }, {}),
    };
  }

  // ---------- 11. 收尾检查 ----------
  {
    const finalHealth = await fetch(`http://${HOST}:${HTTP_PORT}/health`, { signal: AbortSignal.timeout(1500) }).then((r) => r.json()).catch((e) => ({ error: e.message }));
    check("A2 server healthy at end", !!finalHealth && finalHealth.ok !== false, JSON.stringify(finalHealth).slice(0, 200));
    const allLogLines = server.lines;
    const fatal = allLogLines.filter((l) => /\[fatal\] uncaught|\[fatal\] rejection|uncaughtException|unhandledRejection/i.test(l));
    check("server process survived without uncaught exception", serverAlive(server) && fatal.length === 0,
      `alive=${serverAlive(server)} fatal=${fatal.length} ${fatal.slice(0, 3).join(" || ").slice(0, 300)}`);
    results.clientDecodeErrorsTotal = client2.decodeErrors;
    results.clientUnknownIdsTotal = client2.unknownIds;
  }
  await client2.close();
  await stopServer(server);
  results.finishedAt = new Date().toISOString();
  results.port = { http: HTTP_PORT, ws: WS_PORT };
  results.dataDir = DATA_DIR;
  const passed = results.checks.filter((c) => c.ok).length;
  const failed = results.checks.filter((c) => !c.ok).length;
  results.summary = { total: results.checks.length, passed, failed };
  fs.writeFileSync(path.join(OUT_DIR, "audit-results.json"), JSON.stringify(results, null, 2));
  console.log(`\nSUMMARY total=${results.checks.length} pass=${passed} fail=${failed} -> ${path.join(OUT_DIR, "audit-results.json")}`);
  if (failed > 0) {
    for (const c of results.checks.filter((x) => !x.ok)) console.log(`FAILED: ${c.name} :: ${c.detail}`);
  }
}

main().catch(async (e) => {
  results.stageErrors.push({ stage: "fatal", message: e && e.stack ? e.stack : String(e) });
  results.finishedAt = new Date().toISOString();
  try { fs.writeFileSync(path.join(OUT_DIR, "audit-results.json"), JSON.stringify(results, null, 2)); } catch { /* ignore */ }
  for (const s of servers) {
    try { if (s.proc.exitCode === null) s.proc.kill("SIGKILL"); } catch { /* ignore */ }
  }
  console.error("[audit] fatal:", e && e.stack ? e.stack : e);
  process.exit(1);
}).finally(async () => {
  // 确保不遗留服务进程
  for (const s of servers) {
    try { if (s.proc && s.proc.exitCode === null) await stopServer(s); } catch { /* ignore */ }
  }
});
