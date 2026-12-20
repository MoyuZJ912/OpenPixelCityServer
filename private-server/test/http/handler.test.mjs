// HTTP 网关黑盒测试：起真实 http server 挂 createHttpHandler，用 fetch / http.request 验证。
//
// 运行（Node 24）：
//   cd private-server
//   node --test test/http/handler.test.mjs

import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { createStore } from "../../src/storage/index.js";
import {
  createHttpHandler,
  SERI_KEY,
  SERVER_STATE_NORMAL,
  DEFAULT_CHANNEL,
} from "../../src/http/handler.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(__dirname, "../../../.."));
const SERVER_ROOT = path.join(PROJECT_ROOT, "server_root");
const VER_PATH = path.join(SERVER_ROOT, "ver.json");
const WS_PORT = 9001;

let server;
let baseUrl;
let httpPort;
const logs = [];

function md5(text) {
  return crypto.createHash("md5").update(text, "utf8").digest("hex");
}

function signServers(channel, dateTime, account) {
  return md5(channel + String(dateTime) + account + SERI_KEY);
}

async function getJson(pathname, init) {
  const res = await fetch(baseUrl + pathname, init);
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  return { res, text, json };
}

async function postJson(pathname, body) {
  return getJson(pathname, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

function rawRequest(pathname, method = "GET") {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: httpPort, path: pathname, method },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () =>
          resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.on("error", reject);
    req.end();
  });
}

before(async () => {
  assert.ok(fs.existsSync(VER_PATH), `missing ${VER_PATH}`);
  const handler = createHttpHandler({
    projectRoot: PROJECT_ROOT,
    wsPort: WS_PORT,
    store: null,
    config: null,
    dispatch: null,
    log: (...args) => logs.push(args.map(String).join(" ")),
  });
  server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end("handler error");
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  httpPort = server.address().port;
  baseUrl = `http://127.0.0.1:${httpPort}`;
});

after(async () => {
  if (!server) return;
  await new Promise((resolve) => {
    server.close(resolve);
    server.closeAllConnections?.();
  });
});

test("GET /formal/bilibili/ver.json 与 server_root/ver.json 逐字节一致，chkVer 为空串", async () => {
  const expected = fs.readFileSync(VER_PATH);
  const res = await fetch(`${baseUrl}/formal/bilibili/ver.json?=${Date.now()}`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const got = Buffer.from(await res.arrayBuffer());
  assert.ok(got.equals(expected), "ver.json 与磁盘文件不一致");
  assert.equal(JSON.parse(got.toString("utf8")).chkVer, "");
});

test("HEAD /formal/bilibili/ver.json 返回正确 Content-Length 且无 body", async () => {
  const expected = fs.readFileSync(VER_PATH);
  const res = await fetch(`${baseUrl}/formal/bilibili/ver.json`, { method: "HEAD" });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-length"), String(expected.length));
  assert.equal(res.headers.get("content-type"), "application/json");
  const body = Buffer.from(await res.arrayBuffer());
  assert.equal(body.length, 0);
});

test("server_root/config 下至少 197 个 .bin 全部 200，内容长度与磁盘一致", async () => {
  const configDir = path.join(SERVER_ROOT, "config");
  const files = fs.readdirSync(configDir).filter((name) => name.endsWith(".bin"));
  assert.ok(files.length >= 197, `config 数量 ${files.length} < 197`);
  for (const [index, name] of files.entries()) {
    const res = await fetch(
      `${baseUrl}/formal/bilibili/config/${encodeURIComponent(name)}?v=${index}`,
    );
    assert.equal(res.status, 200, name);
    assert.equal(res.headers.get("content-type"), "application/octet-stream", name);
    const size = fs.statSync(path.join(configDir, name)).size;
    assert.equal(res.headers.get("content-length"), String(size), name);
    const body = await res.arrayBuffer();
    assert.equal(body.byteLength, size, name);
  }
});

test("remote 样例（json/png/jpg/atlas/mp3/ttf/astc/bin）MIME 正确且逐字节一致", async () => {
  const remoteDir = path.join(PROJECT_ROOT, "remote");
  const all = fs
    .readdirSync(remoteDir, { recursive: true })
    .map(String)
    .map((rel) => rel.split(path.sep).join("/"));
  const wanted = {
    ".json": "application/json",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".atlas": "text/plain",
    ".mp3": "audio/mpeg",
    ".ttf": "font/ttf",
    ".astc": "application/octet-stream",
    ".bin": "application/octet-stream",
  };
  for (const [ext, mime] of Object.entries(wanted)) {
    const rel = all.find((file) => file.endsWith(ext));
    assert.ok(rel, `remote 中没找到 ${ext} 样例`);
    const encoded = rel.split("/").map(encodeURIComponent).join("/");
    const res = await fetch(`${baseUrl}/formal/bilibili/remote/${encoded}`);
    assert.equal(res.status, 200, rel);
    assert.equal(res.headers.get("content-type"), mime, rel);
    const got = Buffer.from(await res.arrayBuffer());
    const expected = fs.readFileSync(path.join(remoteDir, rel));
    assert.ok(got.equals(expected), `${rel} 内容不一致`);
  }
});

test("xkbilibilicode.jpg 与 xkclubimg.png 逐字节一致", async () => {
  const cases = [
    [
      "/formal/bilibili/xkbilibilicode.jpg",
      path.join(SERVER_ROOT, "xkbilibilicode.jpg"),
      "image/jpeg",
    ],
    [
      "/formal/newwxxk/xkclubimg.png",
      path.join(
        PROJECT_ROOT,
        "external",
        "cdn-dhxk.akbing.com",
        "formal",
        "newwxxk",
        "xkclubimg.png",
      ),
      "image/png",
    ],
  ];
  for (const [urlPath, filePath, mime] of cases) {
    const res = await fetch(baseUrl + urlPath);
    assert.equal(res.status, 200, urlPath);
    assert.equal(res.headers.get("content-type"), mime, urlPath);
    const got = Buffer.from(await res.arrayBuffer());
    assert.ok(got.equals(fs.readFileSync(filePath)), `${urlPath} 内容不一致`);
  }
});

test("可选 /xk/** 映射到 app/** 且 JS MIME 正确", async () => {
  const file = path.join(PROJECT_ROOT, "app", "gamebridge.js");
  const res = await fetch(`${baseUrl}/xk/gamebridge.js`);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("content-type"), "application/javascript");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const got = Buffer.from(await res.arrayBuffer());
  assert.ok(got.equals(fs.readFileSync(file)), "/xk/gamebridge.js 内容不一致");
});

test("GET /ip/addr 正确签名返回本地归属地", async () => {
  const dateTime = Date.now();
  const { res, json } = await getJson(
    `/ip/addr?date_time=${dateTime}&sign=${md5(String(dateTime) + SERI_KEY)}`,
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(json, {
    data: { city_name: "Local", region_name: "Local", country_name: "CN" },
  });
});

test("GET /ip/addr 错误签名/缺字段返回 400 bad sign 并记录日志", async () => {
  const dateTime = Date.now();
  for (const urlPath of [
    `/ip/addr?date_time=${dateTime}&sign=${"0".repeat(32)}`,
    `/ip/addr?date_time=${dateTime}`,
    `/ip/addr?sign=${md5(String(dateTime) + SERI_KEY)}`,
  ]) {
    const { res, json } = await getJson(urlPath);
    assert.equal(res.status, 400, urlPath);
    assert.deepEqual(json, { error: "bad sign" }, urlPath);
    assert.equal(res.headers.get("access-control-allow-origin"), "*");
  }
  assert.ok(logs.some((line) => line.includes("bad sign")), "签名失败未写日志");
});

test("POST /serversV15 校验签名并返回本地服务器结构（指向 wsPort）", async () => {
  const channel = DEFAULT_CHANNEL;
  const account = "100001";
  const dateTime = Date.now();
  const body = {
    channel,
    account,
    ext: "",
    date_time: dateTime,
    sign: signServers(channel, dateTime, account),
    tdchannel: "0",
  };
  const { res, json } = await postJson(`/serversV15?=${dateTime}`, body);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const data = json.data;
  assert.deepEqual(data.pld, []);
  assert.equal(data.wss, false);
  assert.equal(data.wh, 0);
  // 客户端 xkfGetSrTags 只给 ifshow!=1 且 ms 里存在的 pf 生成标签；必须回 xkbeta 才显示服务器。
  assert.deepEqual(data.ms, { xkbeta: 100 });
  assert.equal(data.ds.length, 1);
  const item = data.ds[0];
  // 选服标签用平台 pf（xkbeta），不是渠道串；ms 里必须同时给出该标签。
  assert.equal(item.pf, "xkbeta");
  assert.equal(item.sid, 1);
  assert.equal(item.sn, "本地服");
  assert.equal(item.h, "127.0.0.1");
  assert.equal(item.port, WS_PORT);
  // 客户端源码 SerState = { n2o3rmal: 0, close: 1 }；1 会导致维护视图/不自动进服。
  assert.equal(SERVER_STATE_NORMAL, 0);
  assert.equal(item.state, 0);
  assert.equal(item.isWss, false);
  assert.equal(item.ot, 0);
});

test("POST /serversV15 错误签名/字段缺失/非法 JSON 返回 400", async () => {
  const good = {
    channel: DEFAULT_CHANNEL,
    account: "100001",
    ext: "",
    date_time: Date.now(),
    tdchannel: "0",
  };
  const badCases = [
    { ...good, sign: "0".repeat(32) },
    { ...good, sign: signServers(good.channel, good.date_time, good.account) },
    { account: good.account, date_time: good.date_time, sign: "0".repeat(32) },
    { channel: good.channel, date_time: good.date_time, sign: "0".repeat(32) },
    { channel: good.channel, account: good.account, sign: "0".repeat(32) },
  ];
  // 第 2 个 case 用 date_time 改掉后签名仍按旧值计算，保证确实不匹配。
  badCases[1].date_time = good.date_time + 1;
  for (const body of badCases) {
    const { res, json } = await postJson(`/serversV15?=${Date.now()}`, body);
    assert.equal(res.status, 400);
    assert.deepEqual(json, { error: "bad sign" });
  }
  const invalid = await fetch(`${baseUrl}/serversV15`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{not json",
  });
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: "invalid json" });
  assert.equal(invalid.headers.get("access-control-allow-origin"), "*");
});

test("POST /serversV15 超过 body 大小限制返回 413", async () => {
  const channel = DEFAULT_CHANNEL;
  const account = "100001";
  const dateTime = Date.now();
  const body = {
    channel,
    account,
    ext: "x".repeat(70 * 1024),
    date_time: dateTime,
    sign: signServers(channel, dateTime, account),
    tdchannel: "0",
  };
  const { res, json } = await postJson(`/serversV15?=${dateTime}`, body);
  assert.equal(res.status, 413);
  assert.deepEqual(json, { error: "body too large" });
});

test("POST /notices 正确签名返回 {data:[]}；错误签名返回 400 bad sign", async () => {
  const channel = DEFAULT_CHANNEL;
  const account = "100001";
  const dateTime = Date.now();
  const sign = signServers(channel, dateTime, account);
  const body = {
    date_time: dateTime,
    channel,
    lang: "cn",
    account,
    sid: 1,
    pf: channel,
    sign,
  };
  const ok = await postJson(`/notices?=${dateTime}`, body);
  assert.equal(ok.res.status, 200);
  assert.equal(ok.res.headers.get("access-control-allow-origin"), "*");
  assert.deepEqual(ok.json, { data: [] });

  const bad = await postJson(`/notices?=${dateTime}`, { ...body, sign: "0".repeat(32) });
  assert.equal(bad.res.status, 400);
  assert.deepEqual(bad.json, { error: "bad sign" });

  const missing = await postJson(`/notices?=${dateTime}`, { ...body, account: undefined });
  assert.equal(missing.res.status, 400);
  assert.deepEqual(missing.json, { error: "bad sign" });
});

test("GET /health 返回 http 端口、wsPort 与 ok", async () => {
  const { res, json } = await getJson("/health");
  assert.equal(res.status, 200);
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  assert.equal(json.ok, true);
  assert.equal(json.http, httpPort);
  assert.equal(json.wsPort, WS_PORT);

  const head = await fetch(`${baseUrl}/health`, { method: "HEAD" });
  assert.equal(head.status, 200);
  assert.equal(Buffer.from(await head.arrayBuffer()).length, 0);
});

test("根路径 / 返回服务说明 JSON", async () => {
  const { res, json } = await getJson("/");
  assert.equal(res.status, 200);
  assert.equal(json.ok, true);
  assert.equal(json.wsPort, WS_PORT);
  assert.ok(Array.isArray(json.endpoints));
});

test("OPTIONS 任意路径返回 204 与 CORS 预检头", async () => {
  for (const urlPath of ["/serversV15", "/ip/addr", "/formal/bilibili/ver.json", "/nope"]) {
    const res = await fetch(baseUrl + urlPath, {
      method: "OPTIONS",
      headers: {
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "content-type",
      },
    });
    assert.equal(res.status, 204, urlPath);
    assert.equal(res.headers.get("access-control-allow-origin"), "*", urlPath);
    assert.equal(res.headers.get("access-control-allow-methods"), "GET, POST, DELETE, OPTIONS", urlPath);
    assert.equal(res.headers.get("access-control-allow-headers"), "Content-Type", urlPath);
    assert.equal(Buffer.from(await res.arrayBuffer()).length, 0, urlPath);
  }
});

test("未知路径、错误方法返回 404/405 JSON 且带 CORS", async () => {
  const notFound = await getJson("/no/such/path");
  assert.equal(notFound.res.status, 404);
  assert.deepEqual(notFound.json, { error: "not found" });
  assert.equal(notFound.res.headers.get("access-control-allow-origin"), "*");

  const wrongMethod = await getJson("/serversV15");
  assert.equal(wrongMethod.res.status, 405);
  assert.deepEqual(wrongMethod.json, { error: "method not allowed" });
  assert.equal(wrongMethod.res.headers.get("allow"), "POST, OPTIONS");

  const missingConfig = await getJson("/formal/bilibili/config/does_not_exist.bin");
  assert.equal(missingConfig.res.status, 404);
  const notBin = await getJson("/formal/bilibili/config/ver.json");
  assert.equal(notBin.res.status, 404);
});

test("路径穿越（原始/URL 编码/反斜杠/双重编码）不会泄露出 server_root/ver.json", async () => {
  const expected = fs.readFileSync(VER_PATH);
  const attackPaths = [
    "/formal/bilibili/remote/../../server_root/ver.json",
    "/formal/bilibili/remote/../../../server_root/ver.json",
    "/formal/bilibili/remote/%2e%2e/%2e%2e/server_root/ver.json",
    "/formal/bilibili/remote/..%2f..%2fserver_root%2fver.json",
    "/formal/bilibili/config/..%2f..%2fver.json",
    "/xk/..%2f..%2fserver_root%2fver.json",
    "/formal/bilibili/remote/%252e%252e/%252e%252e/server_root/ver.json",
    "/formal/bilibili/remote/..%5c..%5cserver_root%5cver.json",
    "/formal/bilibili/remote/%00/ver.json",
  ];
  for (const attackPath of attackPaths) {
    const result = await rawRequest(attackPath);
    assert.ok(
      result.status === 400 || result.status === 404,
      `${attackPath} 返回了 ${result.status}`,
    );
    assert.ok(!result.body.equals(expected), `${attackPath} 泄露了 ver.json`);
  }
});

test("POST /accounts 与 DELETE /accounts/:uid 支持用户名写入、保护系统账号与踢线回调", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-http-acc-"));
  const store = createStore({ dataDir: dir, log: () => {} });
  const kicked = [];
  const deletedCb = [];
  const h = createHttpHandler({
    projectRoot: PROJECT_ROOT,
    wsPort: WS_PORT,
    store,
    kickUid: (uid) => { kicked.push(uid); return true; },
    onAccountDeleted: (uid, playerIds) => { deletedCb.push({ uid, playerIds }); },
    log: () => {},
  });
  const srv = http.createServer((req, res) => { Promise.resolve(h(req, res)); });
  await new Promise((resolve) => srv.listen(0, "127.0.0.1", resolve));
  const url = `http://127.0.0.1:${srv.address().port}`;
  t.after(async () => {
    await new Promise((resolve) => srv.close(resolve));
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // 注册新账号用户名
  const r1 = await fetch(`${url}/accounts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ uid: "910001", username: "绯红法师" }),
  });
  assert.equal(r1.status, 200);
  const j1 = await r1.json();
  assert.equal(j1.ok, true);
  assert.equal(j1.username, "绯红法师");
  assert.equal(store.getAccount("910001").username, "绯红法师");

  // 已有角色时不覆盖 username
  const p1 = store.createPlayer("910001", { name: "绯红法师" });
  const r2 = await fetch(`${url}/accounts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ uid: "910001", username: "别的名称" }),
  });
  assert.equal((await r2.json()).username, "绯红法师");

  // 拒绝非法/系统 UID
  assert.equal((await fetch(`${url}/accounts`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ uid: "__xk_social_system__", username: "bad" }),
  })).status, 400);
  assert.equal((await fetch(`${url}/accounts/__xk_social_system__`, { method: "DELETE" })).status, 400);
  assert.equal((await fetch(`${url}/accounts/999999`, { method: "DELETE" })).status, 404);

  // 正常删除触发 kickUid 和 onAccountDeleted
  const del = await fetch(`${url}/accounts/910001`, { method: "DELETE" });
  assert.equal(del.status, 200);
  const dj = await del.json();
  assert.deepEqual(dj, { ok: true, uid: "910001", deletedPlayers: [p1.id] });
  assert.deepEqual(kicked, ["999999", "910001"]);
  assert.deepEqual(deletedCb, [{ uid: "910001", playerIds: [p1.id] }]);
  assert.equal(store.getAccount("910001"), null);
});
