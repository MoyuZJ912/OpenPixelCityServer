// 零依赖 YAML 配置、Auth 鉴权服务、多服 Dispatch 与 HTTP 网关集成测试。
//
// 运行：
//   cd private-server
//   node --test --test-concurrency=1 test/systems/dispatch-config.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";

import { parseYaml, loadServerConfig, SERVER_STATE_NORMAL } from "../../src/config/server-config.js";
import {
  hashPassword,
  verifyPassword,
  generateRandomPassword,
  loadOrCreateAuthSecret,
  createAuthService,
} from "../../src/auth/index.js";
import { createStore } from "../../src/storage/index.js";
import { createHttpHandler, SERI_KEY, DEFAULT_CHANNEL } from "../../src/http/handler.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(__dirname, "../../../.."));
const SERVER_ROOT = path.join(PROJECT_ROOT, "Server", "private-server");

function md5(text) {
  return crypto.createHash("md5").update(text, "utf8").digest("hex");
}

function makeSignedServerBody(extra = {}) {
  const channel = DEFAULT_CHANNEL;
  const account = "100001";
  const dateTime = Date.now();
  return {
    channel,
    account,
    ext: "",
    date_time: dateTime,
    sign: md5(channel + String(dateTime) + account + SERI_KEY),
    tdchannel: "0",
    ...extra,
  };
}

function makeTempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

async function startServer(handler) {
  const server = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((err) => {
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end(String(err));
      }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = server.address().port;
  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise((resolve) => {
        server.close(resolve);
        server.closeAllConnections?.();
      }),
  };
}

test("parseYaml: 注释、嵌套映射、标量数组、映射数组、引号、布尔、数字、flow 与 CRLF", () => {
  assert.deepEqual(parseYaml(""), {});
  assert.deepEqual(parseYaml("   # only comment\r\n# second\r\n"), {});

  const yaml = [
    "\uFEFF# 顶部注释",
    "mode: all # 行内注释",
    "http:",
    '  host: "0.0.0.0"',
    "  port: 8088",
    "  url: https://example.com/#frag",
    "  note: 'it''s ok # not comment'",
    '  escaped: "line1\\nline2\\t\\"q\\"\\\\\\u4e2d"',
    "  ratio: 1.5",
    "  neg: -42",
    "  emptyVal:",
    "  nil: ~",
    "  yesFlag: true",
    "  noFlag: false",
    "tags: [alpha, 'beta', 3, true]",
    "emptyArr: []",
    "emptyObj: {}",
    "inlineObj: {a: 1, b: \"two\", c: [1, 2]}",
    "scalars:",
    "  - one",
    "  - 2",
    "  - false",
    "servers:",
    "  - sid: 1",
    '    sn: "一区"',
    "    isWss: true",
    "    port: 9001",
    "  - sid: 2",
    "    sn: 二区",
    "    isWss: false",
    "    port: 9002",
  ].join("\r\n");

  assert.deepEqual(parseYaml(yaml), {
    mode: "all",
    http: {
      host: "0.0.0.0",
      port: 8088,
      url: "https://example.com/#frag",
      note: "it's ok # not comment",
      escaped: 'line1\nline2\t"q"\\中',
      ratio: 1.5,
      neg: -42,
      emptyVal: null,
      nil: null,
      yesFlag: true,
      noFlag: false,
    },
    tags: ["alpha", "beta", 3, true],
    emptyArr: [],
    emptyObj: {},
    inlineObj: { a: 1, b: "two", c: [1, 2] },
    scalars: ["one", 2, false],
    servers: [
      { sid: 1, sn: "一区", isWss: true, port: 9001 },
      { sid: 2, sn: "二区", isWss: false, port: 9002 },
    ],
  });

  // 也支持序列与父 key 同列缩进
  assert.deepEqual(parseYaml("items:\n- a: 1\n  b: 2\n- a: 3\n"), {
    items: [
      { a: 1, b: 2 },
      { a: 3 },
    ],
  });

  // 错误语法抛出带行号的 Error
  assert.throws(() => parseYaml("a:\n\tb: 1"), /tabs/);
  assert.throws(() => parseYaml('a: "unterminated'), /unterminated/);
  assert.throws(() => parseYaml("not_a_mapping"), /mapping entry/);
  assert.throws(() => parseYaml("__proto__: {polluted: true}"), /disallowed key/);
});

test("loadServerConfig: 默认值、YAML 多服、环境变量、CLI 覆盖与校验报错", (t) => {
  const tmpDir = makeTempDir("xk-cfg-");
  t.after(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

  // 1. 无 YAML 时使用默认值，state 必须为 0（SerState.n2o3rmal）
  const defaults = loadServerConfig({ argv: ["node", "main.js"], env: {}, serverRoot: tmpDir });
  assert.equal(defaults.mode, "all");
  assert.deepEqual(defaults.http, { host: "0.0.0.0", port: 8088 });
  assert.deepEqual(defaults.ws, { host: "0.0.0.0", port: 9001 });
  assert.equal(defaults.dispatch.servers.length, 1);
  assert.deepEqual(defaults.dispatch.servers[0], {
    sid: 1,
    sn: "本地服",
    pf: "xkbeta",
    h: "auto",
    port: 9001,
    isWss: false,
    state: SERVER_STATE_NORMAL,
    isOpen: true,
    is_full: false,
    new: false,
  });
  assert.equal(defaults.auth.mode, "local");
  assert.equal(defaults.auth.tokenTtlSec, 604800);
  assert.equal(defaults.auth.allowRegister, true);
  assert.deepEqual(defaults.gm, { enabled: true, defaultAllowNewUsers: true });
  assert.deepEqual(defaults.admin, {
    enabled: false,
    host: "127.0.0.1",
    port: 8091,
    username: "admin",
    password: "",
  });
  assert.equal(defaults.sourcePath, null);

  // 2. 示例 YAML 文件可直接解析通过
  const examplePath = path.join(SERVER_ROOT, "server.example.yaml");
  const exampleCfg = loadServerConfig({ configPath: examplePath, argv: ["node", "main.js"], env: {} });
  assert.equal(exampleCfg.mode, "all");
  assert.equal(exampleCfg.dispatch.servers[0].state, 0);
  assert.equal(exampleCfg.sourcePath, path.resolve(examplePath));

  // 3. 省略 dispatch.servers 时按 ws.port 默认生成单服
  const minimalPath = path.join(tmpDir, "minimal.yaml");
  fs.writeFileSync(minimalPath, "ws:\n  port: 9123\n", "utf8");
  const minimalCfg = loadServerConfig({ configPath: minimalPath, argv: ["node", "main.js"], env: {} });
  assert.equal(minimalCfg.ws.port, 9123);
  assert.equal(minimalCfg.dispatch.servers.length, 1);
  assert.equal(minimalCfg.dispatch.servers[0].port, 9123);
  assert.equal(minimalCfg.dispatch.servers[0].h, "auto");

  // 4. 多服 YAML + env + CLI 覆盖（CLI 优先级高于 env 和 YAML）
  const multiPath = path.join(tmpDir, "multi.yaml");
  fs.writeFileSync(
    multiPath,
    [
      "mode: dispatch",
      "http:",
      "  host: 127.0.0.1",
      "  port: 8080",
      "ws:",
      "  host: 127.0.0.1",
      "  port: 9010",
      "dispatch:",
      "  servers:",
      "    - sid: 1",
      '      sn: "一区"',
      "      pf: xkbeta",
      "      h: auto",
      "      port: 9011",
      "      isWss: false",
      "      state: 0",
      "      isOpen: true",
      "      is_full: false",
      "      new: true",
      "    - sid: 2",
      '      sn: "二区"',
      "      pf: otherpf",
      "      h: game2.example.com",
      "      port: 9443",
      "      isWss: true",
      "      state: 1",
      "      isOpen: false",
      "      is_full: true",
      "      new: false",
      "auth:",
      "  mode: token",
      "  secret: my-yaml-secret",
      "  tokenTtlSec: 3600",
      "  allowRegister: false",
      "gm:",
      "  enabled: false",
      "  defaultAllowNewUsers: false",
      "admin:",
      "  enabled: false",
      "  host: 127.0.0.1",
      "  port: 8095",
      "  username: ops",
      "  password: secret",
    ].join("\n"),
    "utf8",
  );
  const env = {
    XK_MODE: "game",
    XK_HOST: "10.0.0.5",
    HTTP_PORT: "8081",
    WS_PORT: "9020",
    XK_AUTH_MODE: "local",
    XK_ADMIN_ENABLED: "true",
    XK_ADMIN_PORT: "8096",
    XK_ADMIN_HOST: "0.0.0.0",
  };
  const fromEnv = loadServerConfig({ configPath: multiPath, argv: ["node", "main.js"], env });
  assert.equal(fromEnv.mode, "game");
  assert.equal(fromEnv.http.host, "10.0.0.5");
  assert.equal(fromEnv.http.port, 8081);
  assert.equal(fromEnv.ws.host, "10.0.0.5");
  assert.equal(fromEnv.ws.port, 9020);
  assert.equal(fromEnv.auth.mode, "local");
  assert.equal(fromEnv.auth.secret, "my-yaml-secret");
  assert.equal(fromEnv.auth.tokenTtlSec, 3600);
  assert.equal(fromEnv.auth.allowRegister, false);
  assert.equal(fromEnv.gm.enabled, false);
  assert.equal(fromEnv.gm.defaultAllowNewUsers, false);
  assert.deepEqual(fromEnv.admin, {
    enabled: true,
    host: "0.0.0.0",
    port: 8096,
    username: "ops",
    password: "secret",
  });
  assert.equal(fromEnv.dispatch.servers.length, 2);
  assert.equal(fromEnv.dispatch.servers[1].isWss, true);
  assert.equal(fromEnv.dispatch.servers[1].state, 1);

  const fromCli = loadServerConfig({
    argv: [
      "node",
      "main.js",
      "--config",
      multiPath,
      "--mode",
      "all",
      "--host=0.0.0.0",
      "--http-port",
      "8888",
      "--ws-port=9999",
      "--auth-mode",
      "token",
      "--admin-enabled",
      "false",
      "--admin-port",
      "8199",
      "--admin-host",
      "127.0.0.1",
    ],
    env,
  });
  assert.equal(fromCli.mode, "all");
  assert.equal(fromCli.http.host, "0.0.0.0");
  assert.equal(fromCli.http.port, 8888);
  assert.equal(fromCli.ws.host, "0.0.0.0");
  assert.equal(fromCli.ws.port, 9999);
  assert.equal(fromCli.auth.mode, "token");
  assert.equal(fromCli.admin.enabled, false);
  assert.equal(fromCli.admin.port, 8199);
  assert.equal(fromCli.admin.host, "127.0.0.1");

  // 5. 非法配置报错
  assert.throws(
    () => loadServerConfig({ configPath: path.join(tmpDir, "missing.yaml"), argv: ["node"], env: {} }),
    /not found/,
  );
  assert.throws(
    () => loadServerConfig({ argv: ["node", "--mode", "invalid"], env: {}, serverRoot: tmpDir }),
    /invalid mode/,
  );
  assert.throws(
    () => loadServerConfig({ argv: ["node", "--http-port", "0"], env: {}, serverRoot: tmpDir }),
    /invalid http\.port/,
  );
  assert.throws(
    () => loadServerConfig({ argv: ["node", "--ws-port", "70000"], env: {}, serverRoot: tmpDir }),
    /invalid ws\.port/,
  );
  assert.throws(
    () => loadServerConfig({ argv: ["node", "--auth-mode", "oauth"], env: {}, serverRoot: tmpDir }),
    /invalid auth\.mode/,
  );

  const dupPath = path.join(tmpDir, "dup.yaml");
  fs.writeFileSync(
    dupPath,
    "dispatch:\n  servers:\n    - sid: 1\n      sn: A\n    - sid: 1\n      sn: B\n",
    "utf8",
  );
  assert.throws(() => loadServerConfig({ configPath: dupPath, argv: ["node"], env: {} }), /duplicate/);

  const badStatePath = path.join(tmpDir, "bad-state.yaml");
  fs.writeFileSync(
    badStatePath,
    "dispatch:\n  servers:\n    - sid: 1\n      state: 9\n",
    "utf8",
  );
  assert.throws(() => loadServerConfig({ configPath: badStatePath, argv: ["node"], env: {} }), /state/);

  const emptyServersPath = path.join(tmpDir, "empty-servers.yaml");
  fs.writeFileSync(emptyServersPath, "dispatch:\n  servers: []\n", "utf8");
  assert.throws(() => loadServerConfig({ configPath: emptyServersPath, argv: ["node"], env: {} }), /non-empty array/);
});

test("auth helpers: hashPassword/verifyPassword, generateRandomPassword, loadOrCreateAuthSecret", (t) => {
  const h1 = hashPassword("correct horse battery staple");
  const h2 = hashPassword("correct horse battery staple");
  assert.match(h1, /^scrypt\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
  assert.notEqual(h1, h2, "每次应使用独立随机盐");
  assert.equal(verifyPassword("correct horse battery staple", h1), true);
  assert.equal(verifyPassword("wrong password", h1), false);
  for (const bad of ["", null, undefined, "plain$abc$def", "scrypt$zz$11", "scrypt$00$000", "scrypt$$"]) {
    assert.equal(verifyPassword("pw", bad), false);
  }
  assert.equal(verifyPassword(null, h1), false);

  const p1 = generateRandomPassword();
  const p2 = generateRandomPassword(24);
  assert.equal(p1.length, 18);
  assert.equal(p2.length, 24);
  assert.match(p1, /^[A-Za-z0-9]+$/);
  assert.notEqual(p1, p2);

  const dir = makeTempDir("xk-auth-sec-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(loadOrCreateAuthSecret(dir, "configured-secret"), "configured-secret");
  assert.equal(fs.existsSync(path.join(dir, "auth-secret.json")), false);

  const created = loadOrCreateAuthSecret(dir, "");
  assert.match(created, /^[0-9a-f]{64}$/);
  const secretFile = path.join(dir, "auth-secret.json");
  assert.equal(fs.existsSync(secretFile), true);
  assert.equal(loadOrCreateAuthSecret(dir, ""), created);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(secretFile).mode & 0o777, 0o600);
  }
});

test("auth token & service: signToken/verifyToken (篡改/过期/跨密钥) 与 setUserPassword", (t) => {
  const dir = makeTempDir("xk-auth-svc-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createStore({ dataDir: dir, log: () => {} });
  const auth = createAuthService({ store, secret: "unit-secret", tokenTtlSec: 120, allowRegister: true });

  const token = auth.signToken({ uid: "10001", username: "Alice" });
  const ok = auth.verifyToken(token);
  assert.equal(ok.ok, true);
  assert.equal(ok.uid, "10001");
  assert.equal(ok.username, "Alice");
  assert.ok(ok.exp > Math.floor(Date.now() / 1000));

  // 篡改签名 / 载荷 / 密钥 / 格式
  const [payloadB64, sigB64] = token.split(".");
  const tamperedPayload = Buffer.from(
    JSON.stringify({ uid: "99999", username: "Admin", exp: ok.exp }),
    "utf8",
  ).toString("base64url");
  assert.equal(auth.verifyToken(`${tamperedPayload}.${sigB64}`).ok, false);
  const flippedSig = `${sigB64[0] === "A" ? "B" : "A"}${sigB64.slice(1)}`;
  assert.equal(auth.verifyToken(`${payloadB64}.${flippedSig}`).ok, false);
  assert.equal(auth.verifyToken("not-a-token").ok, false);
  assert.equal(auth.verifyToken("").ok, false);
  const otherAuth = createAuthService({ store, secret: "other-secret" });
  assert.equal(otherAuth.verifyToken(token).ok, false);

  // 过期 token
  const expiredPayload = Buffer.from(
    JSON.stringify({ uid: "10001", username: "Alice", exp: Math.floor(Date.now() / 1000) - 5 }),
    "utf8",
  ).toString("base64url");
  const expiredSig = crypto.createHmac("sha256", "unit-secret").update(expiredPayload).digest("base64url");
  const expRes = auth.verifyToken(`${expiredPayload}.${expiredSig}`);
  assert.equal(expRes.ok, false);
  assert.equal(expRes.reason, "expired");

  // register + allowRegister: false + setUserPassword + 重载持久化
  const reg = auth.register("Alice_01", "pass1234", { channel: "web", banned: true });
  assert.equal(reg.ok, true);
  assert.equal(reg.status, 201);
  assert.equal("passwordHash" in reg, false);
  const acc = store.getAccount(reg.uid);
  assert.equal(acc.banned, undefined, "meta 不应覆盖受保护字段 banned");
  assert.equal(acc.channel, "web");
  assert.equal(auth.register("alice_01", "pass5678").status, 409);

  const closedAuth = createAuthService({ store, secret: "unit-secret", allowRegister: false });
  assert.equal(closedAuth.register("Bob_02", "pass1234").status, 403);

  auth.setUserPassword(acc, "newpass999");
  assert.equal(auth.login("Alice_01", "pass1234").ok, false);
  assert.equal(auth.login("Alice_01", "newpass999").ok, true);

  // 重启加载后仍可登录（索引从 store.json 恢复）
  const store2 = createStore({ dataDir: dir, log: () => {} });
  const auth2 = createAuthService({ store: store2, secret: "unit-secret" });
  assert.equal(auth2.login("alice_01", "newpass999").ok, true);
  assert.equal(auth2.register("ALICE_01", "another123").status, 409);
});

test("HTTP auth 路由：register -> login -> me、封禁拒绝、internal/verify-token 与脱敏", async (t) => {
  const dir = makeTempDir("xk-http-auth-");
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = createStore({ dataDir: dir, log: () => {} });
  const authService = createAuthService({ store, secret: "http-secret", allowRegister: true });
  const logs = [];
  const handler = createHttpHandler({
    projectRoot: PROJECT_ROOT,
    wsPort: 9001,
    store,
    authService,
    internalSecret: "svc-internal-key",
    log: (...args) => logs.push(args.join(" ")),
  });
  const srv = await startServer(handler);
  t.after(srv.close);

  // OPTIONS 含 Authorization 与 X-Internal-Token
  const opt = await fetch(`${srv.baseUrl}/auth/login`, { method: "OPTIONS" });
  assert.equal(opt.status, 204);
  assert.match(opt.headers.get("access-control-allow-headers"), /Authorization/);
  assert.match(opt.headers.get("access-control-allow-headers"), /X-Internal-Token/);

  // 参数校验
  const badUser = await fetch(`${srv.baseUrl}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "a", password: "password123" }),
  });
  assert.equal(badUser.status, 400);

  const badPass = await fetch(`${srv.baseUrl}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "ValidUser", password: "123" }),
  });
  assert.equal(badPass.status, 400);

  // 注册成功
  const regRes = await fetch(`${srv.baseUrl}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "HeroUser", password: "SuperSecretPassword!" }),
  });
  assert.equal(regRes.status, 201);
  const regJson = await regRes.json();
  assert.equal(regJson.ok, true);
  assert.equal(regJson.username, "HeroUser");
  assert.ok(regJson.token);
  assert.equal(regJson.passwordHash, undefined);
  assert.equal(regJson.password, undefined);

  // 重复注册（忽略大小写）
  const dupRes = await fetch(`${srv.baseUrl}/auth/register`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "herouser", password: "AnotherPassword!" }),
  });
  assert.equal(dupRes.status, 409);

  // 登录失败 / 成功
  const wrongLogin = await fetch(`${srv.baseUrl}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "HeroUser", password: "wrong" }),
  });
  assert.equal(wrongLogin.status, 401);

  const loginRes = await fetch(`${srv.baseUrl}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "HeroUser", password: "SuperSecretPassword!" }),
  });
  assert.equal(loginRes.status, 200);
  const loginJson = await loginRes.json();
  assert.equal(loginJson.ok, true);
  assert.equal(loginJson.uid, regJson.uid);
  assert.equal(loginJson.passwordHash, undefined);

  // GET /auth/me
  assert.equal((await fetch(`${srv.baseUrl}/auth/me`)).status, 401);
  assert.equal(
    (await fetch(`${srv.baseUrl}/auth/me`, { headers: { Authorization: "Bearer bad.token" } })).status,
    401,
  );
  const meRes = await fetch(`${srv.baseUrl}/auth/me`, {
    headers: { Authorization: `Bearer ${loginJson.token}` },
  });
  assert.equal(meRes.status, 200);
  const meJson = await meRes.json();
  assert.deepEqual(
    { ok: meJson.ok, uid: meJson.uid, username: meJson.username },
    { ok: true, uid: regJson.uid, username: "HeroUser" },
  );

  // POST /internal/verify-token 校验 internalSecret
  const noKey = await fetch(`${srv.baseUrl}/internal/verify-token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ token: loginJson.token }),
  });
  assert.equal(noKey.status, 403);

  const goodVerify = await fetch(`${srv.baseUrl}/internal/verify-token`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "X-Internal-Token": "svc-internal-key",
    },
    body: JSON.stringify({ token: loginJson.token }),
  });
  assert.equal(goodVerify.status, 200);
  assert.equal((await goodVerify.json()).uid, regJson.uid);

  // 封禁后登录、/auth/me、/internal/verify-token 均返回 403
  const acc = store.getAccount(regJson.uid);
  acc.banned = true;
  store.saveAccount(acc);

  assert.equal(
    (await fetch(`${srv.baseUrl}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "HeroUser", password: "SuperSecretPassword!" }),
    })).status,
    403,
  );
  assert.equal(
    (await fetch(`${srv.baseUrl}/auth/me`, { headers: { Authorization: `Bearer ${loginJson.token}` } })).status,
    403,
  );
  assert.equal(
    (await fetch(`${srv.baseUrl}/internal/verify-token`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Internal-Token": "svc-internal-key",
      },
      body: JSON.stringify({ token: loginJson.token }),
    })).status,
    403,
  );

  // 日志不含明文密码或哈希
  for (const line of logs) {
    assert.equal(line.includes("SuperSecretPassword!"), false);
    assert.equal(line.includes("scrypt$"), false);
  }
});

test("POST /internal/verify-token 无 internalSecret 时拒绝非回环地址", async () => {
  const dir = makeTempDir("xk-loopback-");
  try {
    const store = createStore({ dataDir: dir, log: () => {} });
    const authService = createAuthService({ store, secret: "lb-secret" });
    const token = authService.signToken({ uid: "1", username: "lbuser" });
    const handler = createHttpHandler({
      projectRoot: PROJECT_ROOT,
      wsPort: 9001,
      store,
      authService,
      log: () => {},
    });
    const req = Readable.from([JSON.stringify({ token })]);
    req.method = "POST";
    req.url = "/internal/verify-token";
    req.headers = { "content-type": "application/json" };
    req.socket = { remoteAddress: "203.0.113.10" };
    let statusCode = 0;
    let body = "";
    const res = {
      headersSent: false,
      writableEnded: false,
      setHeader() {},
      get statusCode() { return statusCode; },
      set statusCode(v) { statusCode = v; },
      end(chunk) {
        if (chunk) body += chunk.toString("utf8");
        this.headersSent = true;
        this.writableEnded = true;
      },
    };
    await handler(req, res);
    assert.equal(statusCode, 403);
    assert.equal(JSON.parse(body).ok, false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("serversV15 多服列表（auto/显式主机/isWss/ms 计数/tag 过滤与回退）及向后兼容", async (t) => {
  const multiServers = [
    { sid: 1, sn: "一区·本地", pf: "xkbeta", h: "auto", port: 9001, isWss: false, state: 0, isOpen: true, is_full: false, new: true },
    { sid: 2, sn: "二区·公网", pf: "xkbeta", h: "game2.example.com", port: 9443, isWss: true, state: 0, isOpen: true, is_full: true, new: false },
    { sid: 3, sn: "三区·渠道", pf: "otherpf", h: "10.0.0.8", port: 9003, isWss: false, state: 1, isOpen: false, is_full: false, new: false },
  ];
  const multiHandler = createHttpHandler({
    projectRoot: PROJECT_ROOT,
    wsPort: 9001,
    dispatchServers: multiServers,
    log: () => {},
  });
  const multiSrv = await startServer(multiHandler);
  t.after(multiSrv.close);

  // 初始列表（含 x-forwarded-host）
  const initRes = await fetch(`${multiSrv.baseUrl}/serversV15`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-forwarded-host": "192.168.1.99:8088",
    },
    body: JSON.stringify(makeSignedServerBody()),
  });
  assert.equal(initRes.status, 200);
  const initData = (await initRes.json()).data;
  assert.equal(initData.wss, false);
  assert.deepEqual(initData.ms, { xkbeta: 2, otherpf: 3 });
  assert.equal(initData.ds.length, 3);
  assert.equal(initData.ds[0].h, "192.168.1.99");
  assert.equal(initData.ds[0].new, true);
  assert.equal(initData.ds[1].h, "game2.example.com");
  assert.equal(initData.ds[1].isWss, true);
  assert.equal(initData.ds[1].is_full, true);
  assert.equal(initData.ds[2].h, "10.0.0.8");
  assert.equal(initData.ds[2].state, 1);
  assert.equal(initData.ds[2].isOpen, false);

  // tag 请求匹配指定 pf
  const tagRes = await fetch(`${multiSrv.baseUrl}/serversV15`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(makeSignedServerBody({ ms_id: 1, pf: "otherpf" })),
  });
  const tagData = (await tagRes.json()).data;
  assert.equal(tagData.ms_id, 1);
  assert.equal(tagData.sl.length, 1);
  assert.equal(tagData.sl[0].sid, 3);

  // tag 请求无匹配 pf 时回退全量列表，auto 回退 127.0.0.1
  const fallbackTag = await fetch(`${multiSrv.baseUrl}/serversV15`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(makeSignedServerBody({ ms_id: 2, pf: "unknown_pf" })),
  });
  const fbData = (await fallbackTag.json()).data;
  assert.equal(fbData.sl.length, 3);
  assert.equal(fbData.sl[0].h, "127.0.0.1");

  // 向后兼容：不传 dispatchServers 与 authService 时与旧版完全一致
  const legacyHandler = createHttpHandler({
    projectRoot: PROJECT_ROOT,
    wsPort: 9055,
    log: () => {},
  });
  const legacySrv = await startServer(legacyHandler);
  t.after(legacySrv.close);

  const legRes = await fetch(`${legacySrv.baseUrl}/serversV15`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(makeSignedServerBody()),
  });
  const legData = (await legRes.json()).data;
  assert.equal(legData.wss, false);
  assert.deepEqual(legData.ms, { xkbeta: 100 });
  assert.equal(legData.ds.length, 1);
  assert.equal(legData.ds[0].port, 9055);
  assert.equal(legData.ds[0].state, 0);
  assert.equal((await fetch(`${legacySrv.baseUrl}/auth/login`, { method: "POST" })).status, 404);
  const legOpt = await fetch(`${legacySrv.baseUrl}/serversV15`, { method: "OPTIONS" });
  assert.equal(legOpt.headers.get("access-control-allow-headers"), "Content-Type");
});
