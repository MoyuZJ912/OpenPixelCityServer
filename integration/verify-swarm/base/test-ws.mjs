// verifier-1 独立 WebSocket 复核。
// 用法：
//   node test-ws.mjs --mode le --port 19301                 # 真实客户端(小端)兼容性
//   node test-ws.mjs --mode be --phase main --port 19301 --http 18388 --uid <uid> --state-file <file>
//   node test-ws.mjs --mode be --phase limit ...
//   node test-ws.mjs --mode be --phase restart ...
import fs from "node:fs";
import {
  XkClient,
  loadProtocol,
} from "./lib/xk-client.mjs";
import {
  buildCSFrame,
  parseServerFrameClient,
  clientReadHeader,
  hex,
  fromHex,
  makeMessage,
  mulberry32,
} from "./lib/codec.mjs";

const arg = (k, d) => {
  const i = process.argv.indexOf("--" + k);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const MODE = arg("mode", "be"); // le = 真实客户端; be = 当前服务端假设
const PHASE = arg("phase", "main");
const PORT = Number(arg("port", "19301"));
const HTTP = Number(arg("http", "18388"));
const HOST = arg("host", "127.0.0.1");
const PATH = arg("path", "/xkminirelease_1");
const BATCH = Number(arg("batch", "120"));
const STATE_FILE = arg("state-file", "");
const UID = arg("uid", "");
const VER = "1.3.46";
const CHANNEL = "1023513_823";

const proto = loadProtocol();
const le = MODE === "le";
const url = `ws://${HOST}:${PORT}${PATH}`;
const at = new Date().toISOString();
const results = [];
const evidence = {};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail: String(detail).slice(0, 700) });
  console.log(ok ? "PASS" : "FAIL", name, String(detail).slice(0, 320));
}

function j2s3on(uid) {
  return JSON.stringify({
    os: "windows",
    client_ori_version: VER,
    evtInfo: { share_id: 0, share_time: 0, is_new: 1 },
    client_id: "823",
    pid: "823",
    gid: "1023513",
    goodShow: 0,
    location: "Local",
    username: `verify-${uid}`,
    timestamp: Date.now(),
  });
}

function loginObj(uid) {
  return {
    p2l3atform: CHANNEL,
    s2e3rver_id: 1,
    a2c3count: uid,
    c2h3annel: CHANNEL,
    t2i3mestamp: Date.now(),
    t2o3ken: `local-token-${uid}`,
    c2l3ient_ver: VER,
    j2s3on: j2s3on(uid),
    c2o3okie: "",
  };
}

function saveOut() {
  const file = arg("out", "");
  const payload = { at, mode: MODE, phase: PHASE, uid: UID, url, results, evidence };
  if (file) fs.writeFileSync(file, JSON.stringify(payload, null, 2));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${failed.length ? "FAILED" : "ALL_OK"} ${results.length - failed.length}/${results.length} mode=${MODE} phase=${PHASE}`);
  if (failed.length) {
    for (const f of failed) console.log("FAILED:", f.name, "|", f.detail);
    process.exitCode = 1;
  }
}

async function healthOk() {
  try {
    const r = await fetch(`http://${HOST}:${HTTP}/health`);
    const j = await r.json();
    return r.status === 200 && j.ok === true;
  } catch {
    return false;
  }
}

// ---------------- 真实客户端（小端）+ 当前服务端：首包兼容性 ----------------
async function runLe() {
  const c = new XkClient({ url, proto, le: true, autoPing: true, label: "real-le" });
  await c.open();
  await sleep(1000);
  evidence.serverFirstFrame = c.rawFrames[0] || null;
  evidence.serverFrameLen = c.rawFrames[0]?.len;
  check("WS 建连成功（/xkminirelease_1 路径）", c.ws?.readyState === 1, `readyState=${c.ws?.readyState}`);
  check("服务端立即下发首包", !!c.rawFrames[0], evidence.serverFirstFrame ? `len=${c.rawFrames[0].len} hex=${c.rawFrames[0].hex}` : "none");
  if (c.rawFrames[0]) {
    const frame = fromHex(c.rawFrames[0].hex);
    const hdr = clientReadHeader(frame, 1, true);
    evidence.clientReadsTotalLen = hdr.totalLen;
    evidence.clientReadComplete = hdr.complete;
    evidence.expectedTotalLenLE = 4;
    check(
      "真实客户端(小端)把首包 totalLen 读成 4",
      hdr.totalLen === 4,
      `实际 totalLen=${hdr.totalLen} (0x${(hdr.totalLen ?? 0).toString(16)})，服务端帧=${c.rawFrames[0].hex}`,
    );
  }
  check(
    "真实客户端(小端)解出 10006 的 s2e3q=39,k2e3y=22",
    !!c.handshakeSeen && c.handshakeSeen.s2e3q === 39 && c.handshakeSeen.k2e3y === 22,
    `handshakeSeen=${JSON.stringify(c.handshakeSeen)}`,
  );
  check("真实客户端解出 10006 后切 key=22 并自动发 10002（useIdx 从 39 递增）", c.key === 22 && c.useIdx >= 39, `useIdx=${c.useIdx}, key=${c.key}`);
  evidence.rawClientFramesSent = c.useIdxDrops;
  // 补充：即使假设已切到 key=22/seq=39，真实客户端的小端 C→S 心跳也被服务端丢弃
  const leHeartbeat = buildCSFrame(10002, new Uint8Array(0), 22, 39, true);
  evidence.leHeartbeatSentHex = hex(leHeartbeat);
  c.sendRaw(leHeartbeat);
  await sleep(600);
  const hb = c.all.find((m) => m.id === 10002);
  check("补充: 小端 C→S 10002 心跳被服务端解析并回包", !!hb, `sent=${hex(leHeartbeat)} replies=${JSON.stringify(c.all)}`);
  evidence.heartbeatReplied = !!hb;
  check("补充: 服务端未因小端帧崩溃（/health 正常）", await healthOk(), "");
  await c.close();
}

// ---------------- 真实客户端格式（LE，2026-12-20 修订）完整链路 ----------------
async function connectContract() {
  const c = new XkClient({ url, proto, le: true, autoPing: true, label: `contract-${PHASE}` });
  await c.open();
  return c;
}

async function login(c, uid) {
  let m06 = null;
  try {
    m06 = await c.waitFor(10006, 3000);
  } catch (e) {}
  check("A5: 首包 10006 key=1 解出 s2e3q=39,k2e3y=22", !!m06 && m06.msg.s2e3q === 39 && m06.msg.k2e3y === 22, JSON.stringify(m06?.msg));
  check("A5: 客户端切到 key=22,useIdx=39", c.key === 22 && (c.useIdx === 39 || c.useIdx === 40), `key=${c.key}, useIdx=${c.useIdx}`);
  let m02 = null;
  try {
    m02 = await c.waitFor(10002, 3000);
  } catch (e) {}
  check("A6: 10002 心跳回包 t2i3me>0", !!m02 && Number.isFinite(m02.msg.t2i3me) && m02.msg.t2i3me > 0, JSON.stringify(m02?.msg));
  c.send(10000, loginObj(uid));
  let m00 = null;
  try {
    m00 = await c.waitFor(10000, 4000);
  } catch (e) {}
  check(
    "A6: 10000 登录 c2o3de=1、c2l3ient_ver=93、a2c3count 一致",
    !!m00 && m00.msg.c2o3de === 1 && m00.msg.c2l3ient_ver === "93" && String(m00.msg.a2c3count) === uid,
    JSON.stringify(m00?.msg)?.slice(0, 400),
  );
  check("A6: 10000 登录 p2l3ayer_list 为数组", !!m00 && Array.isArray(m00.msg.p2l3ayer_list), "");
  return m00?.msg;
}

async function runMain() {
  const uid = UID || `vfy-${Date.now()}`;
  evidence.uid = uid;
  const c = await connectContract();
  const m00 = await login(c, uid);
  check("A6: 新账号角色列表为空", !!m00 && m00.p2l3ayer_list.length === 0, `list=${JSON.stringify(m00?.p2l3ayer_list)}`);

  // 10004 建角
  c.send(10004, {});
  let m04 = null;
  try { m04 = await c.waitFor(10004, 4000); } catch (e) {}
  check(
    "A6: 10004 建角 c2o3de=1、p2l3ayer_id 为 h~l 字符串、字段齐全",
    !!m04 && m04.msg.c2o3de === 1 && typeof m04.msg.p2l3ayer_id === "string" && /^-?\d+~\d+$/.test(m04.msg.p2l3ayer_id) &&
      typeof m04.msg.n2a3me === "string" && m04.msg.n2a3me.length > 0 && m04.msg.l2e3vel === 1 && m04.msg.s2e3x === 1 && Number.isInteger(m04.msg.r2e3g_time),
    JSON.stringify(m04?.msg),
  );
  const roleId = m04?.msg.p2l3ayer_id;
  evidence.roleId = roleId;

  // 11716 确认（真实客户端建角后自动发）
  c.send(11716, { n2a3me: "Verifier1", s2e3x: 1 });
  let m716 = null;
  try { m716 = await c.waitFor(11716, 4000); } catch (e) {}
  check(
    "A6: 11716 改角色名/性别 c2o3de!=0 且回声 n2a3me=Verifier1",
    !!m716 && m716.msg.c2o3de !== 0 && m716.msg.n2a3me === "Verifier1" && m716.msg.s2e3x === 1,
    JSON.stringify(m716?.msg),
  );

  // 10005 进角
  if (roleId) {
    c.send(10005, { p2l3ayer_id: roleId });
    let m05 = null;
    try { m05 = await c.waitFor(10005, 4000); } catch (e) {}
    check("A7: 10005 进角 c2o3de!=0", !!m05 && m05.msg.c2o3de !== 0, JSON.stringify(m05?.msg));
    let m03 = null;
    try { m03 = await c.waitFor(10003, 4000); } catch (e) {}
    check(
      "A7: 服务端主动推送 10003（t2i3me、o2p3en_time 为服务器秒）",
      !!m03 && typeof m03.msg.t2i3me === "number" && typeof m03.msg.o2p3en_time === "number" && m03.msg.t2i3me > 1700000000 && m03.msg.o2p3en_time > 1700000000,
      JSON.stringify(m03?.msg),
    );
  } else {
    check("A7: 跳过（无 roleId）", false, "");
  }

  // 等系统 handler 的进入游戏首轮推送收完，再开始批量测试
  await sleep(800);
  evidence.pendingBeforeBatch = c.unconsumed.map((r) => r.id);

  // 随机批 C→S（只用 c1tos2 schema 构造合法字段）→ 严格按 s1toc2 解码
  const exclude = new Set([10000, 10002, 10004, 10005, 11716, 10006, 10003, 10001, 10007]);
  const ids = Object.keys(proto.c1tos2)
    .map(Number)
    .filter((id) => !exclude.has(id) && proto.s1toc2[String(id)] && proto.c1tos2[String(id)].length > 0)
    .sort((a, b) => a - b);
  const rand = mulberry32(0x5eed1234);
  // 确定性洗牌
  for (let i = ids.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [ids[i], ids[j]] = [ids[j], ids[i]];
  }
  const chosen = ids.slice(0, Math.min(BATCH, ids.length));
  evidence.batchIds = chosen;
  const allStart = c.all.length;
  const decodeErrStart = c.decodeErrors.length;
  let sentCount = 0;
  for (const id of chosen) {
    const fields = proto.c1tos2[String(id)];
    const obj = makeMessage(fields, rand);
    const r = c.send(id, obj);
    if (r) sentCount++;
  }
  await sleep(2500);
  const replies = c.all.slice(allStart);
  const replyIds = new Set(replies.map((r) => r.id));
  const notInBatch = replies.filter((r) => !chosen.includes(r.id));
  check("批量: 按 c1tos2 schema 发送 N 个协议", sentCount === chosen.length, `sent=${sentCount}/${chosen.length}`);
  check(
    "批量: 所有 S→C 回包均能按 s1toc2 严格解码（无多余/缺失字节）",
    c.decodeErrors.length === decodeErrStart,
    `decodeErrors=${JSON.stringify(c.decodeErrors.slice(decodeErrStart).slice(0, 5))}`,
  );
  check("批量: 回包 id 都在本次发送集合内（无串包）", notInBatch.length === 0, JSON.stringify(notInBatch.slice(0, 5).map((r) => r.id)));
  evidence.batchReplied = replies.length;
  check("批量: 收到回包（0 handler 时 dispatch 默认回包覆盖所有有 s1toc2 的 id）", replies.length > 0, `replied=${replies.length}/${chosen.length}, distinct=${replyIds.size}`);

  // 坏帧 / 未注册 id / 重复 seq / 对端序帧，不应崩溃，心跳仍正常
  const badBefore = { frameErrors: c.decodeErrors.length };
  c.sendRaw(new Uint8Array([1, 2, 3])); // <6
  c.sendRaw(new Uint8Array([0, 0, 0, 4, 0x27, 0x16])); // totalLen 4, id 10006, 无 payload（BE 看似合法但缺 codec 字节）
  c.sendRaw(new Uint8Array(40).fill(0x7f)); // 随机字节
  // 未注册 id 65000，带 payload 的合法帧
  c.sendRaw(buildCSFrame(65000, new Uint8Array([1, 2, 3]), 22, 120, false));
  // 10000 但 payload 截断
  c.sendRaw(buildCSFrame(10000, new Uint8Array([1, 2]), 22, 121, false));
  // 客户端误发 S→C-only 10006（空表）：服务端应忽略
  c.sendRaw(buildCSFrame(10006, new Uint8Array(0), 22, 122, false));
  // 重复 seq=200
  c.sendRaw(buildCSFrame(10002, new Uint8Array(0), 22, 200, false));
  // 小端帧（当前服务端按大端解析，应丢弃）
  c.sendRaw(buildCSFrame(10002, new Uint8Array(0), 22, 201, true));
  // 文本消息
  c.ws.send("hello-not-binary");
  await sleep(1000);
  let hb = null;
  try { hb = await c.waitFor(10002, 3000); } catch (e) {}
  check("坏帧后心跳仍正常（未崩溃）", !!hb && hb.msg.t2i3me > 0, JSON.stringify(hb?.msg));
  check("服务端 /health 正常", await healthOk(), "");
  evidence.badFrameDecodeErrors = c.decodeErrors.length - badBefore.frameErrors;
  evidence.rawFrames = {
    sent: c.sentFrames.slice(0, 8),
    recv: c.rawFrames.slice(0, 8),
  };

  if (STATE_FILE) {
    fs.writeFileSync(STATE_FILE, JSON.stringify({ phase: "main", uid, roleId }, null, 2));
  }
  await c.close();
}

async function runLimit() {
  const uid = UID || `vfy-limit-${Date.now()}`;
  evidence.uid = uid;
  const c = await connectContract();
  await login(c, uid);
  const ids = [];
  for (let i = 1; i <= 9; i++) {
    c.send(10004, {});
    let m = null;
    try { m = await c.waitFor(10004, 4000); } catch (e) {}
    if (m && m.msg.c2o3de === 1) ids.push(m.msg.p2l3ayer_id);
    if (i <= 8) {
      check(`角色上限: 第 ${i} 个创建成功`, !!m && m.msg.c2o3de === 1, JSON.stringify(m?.msg));
    } else {
      check("角色上限: 第 9 个被拒绝（c2o3de=0）", !!m && m.msg.c2o3de === 0 && typeof m.msg.m2s3g === "string", JSON.stringify(m?.msg));
    }
  }
  evidence.roleIds = ids;
  check("角色上限: 成功创建 8 个", ids.length === 8, `count=${ids.length}`);
  if (STATE_FILE) {
    fs.writeFileSync(STATE_FILE, JSON.stringify({ phase: "limit", uid, roleIds: ids }, null, 2));
  }
  c.send(10002, {});
  let hb = null;
  try { hb = await c.waitFor(10002, 3000); } catch (e) {}
  check("角色上限测试后心跳仍正常", !!hb && hb.msg.t2i3me > 0, JSON.stringify(hb?.msg));
  await c.close();
  saveOut();
}

async function runRestart() {
  if (!STATE_FILE || !fs.existsSync(STATE_FILE)) {
    check("重启持久化: state 文件存在", false, STATE_FILE);
    saveOut();
    return;
  }
  const st = JSON.parse(fs.readFileSync(STATE_FILE, "utf8"));
  const uid = UID || st.uid;
  evidence.uid = uid;
  evidence.prior = st;
  const c = await connectContract();
  const m00 = await login(c, uid);
  const list = m00?.p2l3ayer_list || [];
  evidence.playerListAfterRestart = list;
  if (st.phase === "limit") {
    check("重启持久化: 角色列表 8 个保持不变", list.length === 8, JSON.stringify(list.map((p) => p.p2l3ayer_id)));
    check("重启持久化: 前 8 个 id 一致", JSON.stringify(list.map((p) => p.p2l3ayer_id)) === JSON.stringify(st.roleIds), JSON.stringify(list.map((p) => p.p2l3ayer_id)));
    c.send(10004, {});
    let m = null;
    try { m = await c.waitFor(10004, 4000); } catch (e) {}
    check("重启后仍然拒绝第 9 个角色", !!m && m.msg.c2o3de === 0, JSON.stringify(m?.msg));
  } else {
    const p = list[0];
    check("重启持久化: 重启后账号角色仍在", list.length === 1, JSON.stringify(list));
    check(
      "重启持久化: 角色 id/名字/性别/等级一致",
      !!p && p.p2l3ayer_id === st.roleId && p.n2a3me === "Verifier1" && p.s2e3x === 1 && p.l2e3vel === 1,
      JSON.stringify(p),
    );
  }
  c.send(10002, {});
  let hb = null;
  try { hb = await c.waitFor(10002, 3000); } catch (e) {}
  check("重启后心跳正常", !!hb && hb.msg.t2i3me > 0, JSON.stringify(hb?.msg));
  await c.close();
  saveOut();
}

if (MODE === "le") {
  await runLe().catch((e) => { check("LE 流程异常", false, e.stack || e.message); process.exitCode = 1; });
  saveOut();
} else if (PHASE === "main") {
  await runMain().catch((e) => { check("main 流程异常", false, e.stack || e.message); process.exitCode = 1; });
  saveOut();
} else if (PHASE === "limit") {
  await runLimit().catch((e) => { check("limit 流程异常", false, e.stack || e.message); process.exitCode = 1; });
  saveOut();
} else if (PHASE === "restart") {
  await runRestart().catch((e) => { check("restart 流程异常", false, e.stack || e.message); process.exitCode = 1; });
  saveOut();
}
