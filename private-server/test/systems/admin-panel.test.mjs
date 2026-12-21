// admin-panel 单元测试：真实 config + 临时 dataDir 真实 store + 真实 HTTP 请求
// 运行：cd private-server && node --test --test-concurrency=1 test/systems/admin-panel.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadProtocol } from "../../src/codec/index.js";
import { loadConfigs } from "../../src/config/index.js";
import { createStore } from "../../src/storage/index.js";
import { ensureCore, bagCount, readConfig } from "../../src/systems/core/state.js";
import { loadRuntimeSettings, startAdminServer } from "../../src/admin/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const serverRoot = path.resolve(__dirname, "../..");
const gameRoot = path.resolve(process.env.XK_ROOT || path.resolve(serverRoot, "..", ".."));

let cachedConfig = null;
let cachedProtocol = null;
async function loadSharedFixtures() {
  if (!cachedConfig) cachedConfig = await loadConfigs(gameRoot);
  if (!cachedProtocol) cachedProtocol = loadProtocol(path.join(gameRoot, "_meta", "xkpro.decoded.json"));
  return { config: cachedConfig, protocol: cachedProtocol };
}

function makeTempDir(prefix = "xk-admin-test-") {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function extractCookiePair(res) {
  const setCookie = res.headers.get("set-cookie") || "";
  assert.ok(setCookie, "expected Set-Cookie header");
  return { raw: setCookie, pair: setCookie.split(";")[0] };
}

function pickPlayableAndShieldHero(config) {
  const table = readConfig(config, "h4e5ro_cfg")?.["2"] || {};
  let playableId = 0;
  let shieldId = 0;
  for (const row of Object.values(table)) {
    const id = Number(row?.b2a3se_id || 0);
    if (!id) continue;
    if (Number(row?.shield || 0) === 1 && !shieldId) shieldId = id;
    if (Number(row?.shield || 0) !== 1 && !playableId) playableId = id;
    if (playableId && shieldId) break;
  }
  assert.ok(playableId > 0, "expected a playable hero in h4e5ro_cfg");
  assert.ok(shieldId > 0, "expected a shield=1 hero in h4e5ro_cfg");
  return { playableId, shieldId };
}

test("admin-panel: random password generation, admin.json safety, reuse, explicit override", async (t) => {
  const { config, protocol } = await loadSharedFixtures();
  const dataDir = makeTempDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const store = createStore({ dataDir });
  const logs1 = [];
  const srv1 = await startAdminServer({
    host: "127.0.0.1",
    port: 0,
    username: "admin",
    password: "",
    dataDir,
    store,
    config,
    protocol,
    log: (m) => logs1.push(String(m)),
  });
  try {
    assert.equal(srv1.username, "admin");
    assert.equal(typeof srv1.generatedPassword, "string");
    assert.equal(srv1.generatedPassword.length, 18);

    const adminJsonPath = path.join(dataDir, "admin.json");
    assert.ok(fs.existsSync(adminJsonPath));
    const stat = fs.statSync(adminJsonPath);
    if (process.platform !== "win32") {
      assert.equal(stat.mode & 0o777, 0o600, "admin.json must have 0o600 permissions");
    }
    const rawText = fs.readFileSync(adminJsonPath, "utf8");
    assert.equal(rawText.includes(srv1.generatedPassword), false, "admin.json must NOT contain plaintext password");
    const parsed = JSON.parse(rawText);
    assert.deepEqual(Object.keys(parsed).sort(), ["createdAt", "passwordHash", "username"]);
    assert.equal(parsed.username, "admin");
    assert.ok(parsed.passwordHash.startsWith("scrypt$"));

    // Verify login works with generatedPassword
    const loginRes = await fetch(`http://127.0.0.1:${srv1.port}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: srv1.generatedPassword }),
    });
    assert.equal(loginRes.status, 200);
    const loginJson = await loginRes.json();
    assert.equal(loginJson.ok, true);
    assert.equal(loginJson.username, "admin");
    assert.equal("token" in loginJson, false, "response must not expose session token");
    assert.equal("passwordHash" in loginJson, false, "response must not expose passwordHash");
  } finally {
    await srv1.close();
  }

  // Restart with empty password -> must reuse admin.json hash and log reset instruction
  const logs2 = [];
  const srv2 = await startAdminServer({
    host: "127.0.0.1",
    port: 0,
    username: "admin",
    password: "",
    dataDir,
    store,
    config,
    protocol,
    log: (m) => logs2.push(String(m)),
  });
  try {
    assert.equal(srv2.generatedPassword, null);
    assert.ok(
      logs2.some((m) => m.includes("删除 data/admin.json") && m.includes("admin.password")),
      "expected reset instruction in log",
    );
    const loginRes = await fetch(`http://127.0.0.1:${srv2.port}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: srv1.generatedPassword }),
    });
    assert.equal(loginRes.status, 200);
  } finally {
    await srv2.close();
  }

  // Explicit password overrides without overwriting admin.json
  const beforeAdminJson = fs.readFileSync(path.join(dataDir, "admin.json"), "utf8");
  const srv3 = await startAdminServer({
    host: "127.0.0.1",
    port: 0,
    username: "ops",
    password: "CustomPassword#123",
    dataDir,
    store,
    config,
    protocol,
    log: () => {},
  });
  try {
    assert.equal(srv3.generatedPassword, null);
    assert.equal(fs.readFileSync(path.join(dataDir, "admin.json"), "utf8"), beforeAdminJson);
    const badRes = await fetch(`http://127.0.0.1:${srv3.port}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: srv1.generatedPassword }),
    });
    assert.equal(badRes.status, 401);
    const okRes = await fetch(`http://127.0.0.1:${srv3.port}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "ops", password: "CustomPassword#123" }),
    });
    assert.equal(okRes.status, 200);
  } finally {
    await srv3.close();
  }
});

test("admin-panel: UI, auth gating, overview, users, edit, grant, kick, CSRF, settings persistence", async (t) => {
  const { config, protocol } = await loadSharedFixtures();
  const dataDir = makeTempDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

  const store = createStore({ dataDir });
  // Seed system account/player (must be excluded everywhere)
  store.getOrCreateAccount("__xk_social_system__", { channel: "system" });
  const sysPlayer = store.createPlayer("__xk_social_system__", { name: "SysBot", sex: 1 });

  // Seed real accounts & players
  const acc1 = store.getOrCreateAccount("10001", { channel: "local" });
  acc1.auth = { username: "Alice", usernameLower: "alice", passwordHash: "scrypt$deadbeef$cafebabe", createdAt: Date.now() };
  store.saveAccount(acc1);
  const p1 = store.createPlayer("10001", { name: "爱丽丝", sex: 2 });
  ensureCore(p1, config);
  p1.state.battle = { mainline: { guard: 101003, city: 1, chapter: 1 } };
  store.savePlayer(p1);

  const acc2 = store.getOrCreateAccount("10002", { channel: "local" });
  acc2.auth = { username: "Bob", usernameLower: "bob", passwordHash: "scrypt$00112233$44556677", createdAt: Date.now() };
  acc2.allowGm = false;
  store.saveAccount(acc2);
  const p2 = store.createPlayer("10002", { name: "鲍勃", sex: 1 });
  ensureCore(p2, config);
  store.savePlayer(p2);

  // Account without player yet
  const acc3 = store.getOrCreateAccount("10003", { channel: "local" });
  acc3.auth = { username: "NoChar", usernameLower: "nochar", passwordHash: "scrypt$aa$bb", createdAt: Date.now() };
  store.saveAccount(acc3);

  const pushes = [];
  const kicked = [];
  const passwordResets = [];
  const onlineSet = new Set([p1.id]);

  const hub = {
    onlineCount: () => onlineSet.size,
    isOnline: (pid) => onlineSet.has(Number(pid)),
    sendToPlayer: (pid, id, data) => {
      pushes.push({ pid, id, data });
      return 1;
    },
  };
  const scheduler = { listJobs: () => ["core-daily-sync", "gwar-tick"] };
  const runtimeSettings = loadRuntimeSettings(dataDir, { gmEnabled: true, defaultAllowNewUsers: true });
  const dispatchServers = [
    { sid: 1, sn: "本地一服", pf: "xkbeta", h: "auto", port: 9001, isWss: false, state: 0, isOpen: true, is_full: false, new: true },
  ];

  const srv = await startAdminServer({
    host: "127.0.0.1",
    port: 0,
    username: "admin",
    password: "StrongAdminPassword99",
    dataDir,
    store,
    config,
    protocol,
    hub,
    scheduler,
    dispatchServers,
    mode: "all",
    runtimeSettings,
    kickUid: (uid, reason) => {
      kicked.push({ uid, reason });
      return true;
    },
    setUserPassword: (account, newPassword) => {
      passwordResets.push({ uid: account.uid, len: newPassword.length });
      account.auth = { ...(account.auth || {}), passwordHash: `scrypt$updated$${newPassword.length}` };
      store.saveAccount(account);
    },
    log: () => {},
  });
  const baseUrl = `http://127.0.0.1:${srv.port}`;
  t.after(() => srv.close());

  // 1. Offline HTML UI
  const uiRes = await fetch(`${baseUrl}/`);
  assert.equal(uiRes.status, 200);
  assert.match(uiRes.headers.get("content-type") || "", /text\/html/);
  const html = await uiRes.text();
  assert.ok(html.includes("指尖像素城 · 管理后台"));
  assert.equal(/<script[^>]+src=|<link[^>]+href=/i.test(html), false, "UI must have zero external script/css refs");

  // 2. Public health & unauthenticated 401 checks
  const healthRes = await fetch(`${baseUrl}/api/health`);
  assert.equal(healthRes.status, 200);
  assert.equal((await healthRes.json()).ok, true);

  for (const [method, ep] of [
    ["GET", "/api/overview"],
    ["GET", "/api/users"],
    ["GET", `/api/users/${p1.id}`],
    ["PATCH", `/api/users/${p1.id}`],
    ["POST", `/api/users/${p1.id}/grant`],
    ["POST", `/api/users/${p1.id}/kick`],
    ["PATCH", "/api/settings"],
    ["POST", "/api/logout"],
  ]) {
    const r = await fetch(`${baseUrl}${ep}`, { method });
    assert.equal(r.status, 401, `${method} ${ep} must require auth`);
  }

  // 3. CSRF origin rejection on login
  const csrfLogin = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: "http://evil.example" },
    body: JSON.stringify({ username: "admin", password: "StrongAdminPassword99" }),
  });
  assert.equal(csrfLogin.status, 403);

  // 4. Login & cookie attributes
  const loginRes = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Origin: baseUrl },
    body: JSON.stringify({ username: "admin", password: "StrongAdminPassword99" }),
  });
  assert.equal(loginRes.status, 200);
  const { raw: rawCookie, pair: cookie } = extractCookiePair(loginRes);
  assert.match(rawCookie, /HttpOnly/i);
  assert.match(rawCookie, /SameSite=Strict/i);
  const authHeaders = { Cookie: cookie, "Content-Type": "application/json", Origin: baseUrl };

  // 5. CSRF rejection on authenticated mutation
  const csrfPatch = await fetch(`${baseUrl}/api/settings`, {
    method: "PATCH",
    headers: { Cookie: cookie, "Content-Type": "application/json", Origin: "http://evil.example" },
    body: JSON.stringify({ gmEnabled: false }),
  });
  assert.equal(csrfPatch.status, 403);

  // 6. Overview excludes system account/player
  const ovRes = await fetch(`${baseUrl}/api/overview`, { headers: { Cookie: cookie } });
  assert.equal(ovRes.status, 200);
  const ov = await ovRes.json();
  assert.equal(ov.mode, "all");
  assert.equal(ov.onlineCount, 1);
  assert.equal(ov.accountCount, 3);
  assert.equal(ov.playerCount, 2);
  assert.deepEqual(ov.schedulerJobs, ["core-daily-sync", "gwar-tick"]);
  assert.deepEqual(ov.runtimeSettings, { gmEnabled: true, defaultAllowNewUsers: true });
  assert.equal(ov.servers.length, 1);
  assert.equal(ov.servers[0].sn, "本地一服");

  // 7. Users list excludes __xk_* and never leaks passwordHash/token
  const usersRes = await fetch(`${baseUrl}/api/users?page=1&limit=50`, { headers: { Cookie: cookie } });
  assert.equal(usersRes.status, 200);
  const usersText = await usersRes.text();
  assert.equal(usersText.includes("passwordHash"), false);
  assert.equal(usersText.includes("scrypt$"), false);
  assert.equal(usersText.includes("__xk_"), false);
  const usersData = JSON.parse(usersText);
  assert.equal(usersData.total, 3);
  const u1 = usersData.users.find((u) => u.playerId === p1.id);
  const u2 = usersData.users.find((u) => u.playerId === p2.id);
  const u3 = usersData.users.find((u) => u.uid === "10003");
  assert.ok(u1 && u2 && u3);
  assert.equal(u1.online, true);
  assert.equal(u1.stage, 101003);
  assert.equal(u1.allowGm, true);
  assert.equal(u1.allowGmExplicit, null);
  assert.equal(u2.allowGm, false);
  assert.equal(u2.allowGmExplicit, false);
  assert.equal(u3.playerId, null);

  // Search filter + pagination
  const searchRes = await fetch(`${baseUrl}/api/users?q=alice`, { headers: { Cookie: cookie } });
  const searchData = await searchRes.json();
  assert.equal(searchData.total, 1);
  assert.equal(searchData.users[0].playerId, p1.id);

  // System player detail returns 404
  const sysRes = await fetch(`${baseUrl}/api/users/${sysPlayer.id}`, { headers: { Cookie: cookie } });
  assert.equal(sysRes.status, 404);

  // Detail projection
  const detRes = await fetch(`${baseUrl}/api/users/${p1.id}`, { headers: { Cookie: cookie } });
  assert.equal(detRes.status, 200);
  const det = (await detRes.json()).user;
  assert.ok(Array.isArray(det.currencies) && det.currencies.length > 0);
  assert.ok(Array.isArray(det.heroes) && det.heroes.length > 0);
  assert.equal(typeof det.bagItemCount, "number");
  assert.equal(det.stageDetail.guard, 101003);
  assert.ok(det.city && typeof det.city.officerLv === "number");

  // 8. Edit user validation failures
  assert.equal(
    (await fetch(`${baseUrl}/api/users/${p1.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ level: 99999 }),
    })).status,
    400,
  );
  assert.equal(
    (await fetch(`${baseUrl}/api/users/${p1.id}`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ newPassword: "123" }),
    })).status,
    400,
  );

  // 9. Edit user happy path (name, level, diamond, coin, allowGm, banned, newPassword)
  pushes.length = 0;
  kicked.length = 0;
  const patchRes = await fetch(`${baseUrl}/api/users/${p1.id}`, {
    method: "PATCH",
    headers: authHeaders,
    body: JSON.stringify({
      name: "新爱丽丝",
      level: 25,
      diamond: 8888,
      coin: 77777,
      allowGm: false,
      banned: true,
      newPassword: "NewPassword456",
    }),
  });
  assert.equal(patchRes.status, 200);
  const patchData = await patchRes.json();
  assert.equal(patchData.ok, true);
  assert.equal(patchData.kicked, true);
  assert.equal(patchData.user.name, "新爱丽丝");
  assert.equal(patchData.user.level, 25);
  assert.equal(patchData.user.diamond, 8888);
  assert.equal(patchData.user.coin, 77777);
  assert.equal(patchData.user.allowGm, false);
  assert.equal(patchData.user.allowGmExplicit, false);
  assert.equal(patchData.user.banned, true);
  assert.equal(passwordResets.length, 1);
  assert.equal(passwordResets[0].uid, "10001");
  assert.equal(kicked.length, 1);
  assert.equal(kicked[0].uid, "10001");
  assert.ok(pushes.some((x) => x.pid === p1.id && x.id === 11101), "expected live 11101 push");

  // Reset allowGm to null (inherit default)
  const resetGmRes = await fetch(`${baseUrl}/api/users/${p1.id}`, {
    method: "PATCH",
    headers: authHeaders,
    body: JSON.stringify({ allowGm: null, banned: false }),
  });
  assert.equal(resetGmRes.status, 200);
  const resetGm = (await resetGmRes.json()).user;
  assert.equal(resetGm.allowGmExplicit, null);
  assert.equal(resetGm.allowGm, true);
  assert.equal(resetGm.banned, false);

  // 10. Grant item/currency/hero + invalid IDs
  const { playableId, shieldId } = pickPlayableAndShieldHero(config);

  assert.equal(
    (await fetch(`${baseUrl}/api/users/${p1.id}/grant`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ type: "item", id: 99999999, count: 1 }),
    })).status,
    400,
  );
  assert.equal(
    (await fetch(`${baseUrl}/api/users/${p1.id}/grant`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ type: "hero", id: 99999999, count: 1 }),
    })).status,
    400,
  );
  assert.equal(
    (await fetch(`${baseUrl}/api/users/${p1.id}/grant`, {
      method: "POST",
      headers: authHeaders,
      body: JSON.stringify({ type: "hero", id: shieldId, count: 1 }),
    })).status,
    400,
  );

  // Currency grant
  pushes.length = 0;
  const gCur = await fetch(`${baseUrl}/api/users/${p1.id}/grant`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ type: "item", id: 1, count: 500 }),
  });
  assert.equal(gCur.status, 200);
  assert.equal((await gCur.json()).user.diamond, 9388);
  assert.ok(pushes.some((x) => x.pid === p1.id && x.id === 11101));

  // Bag item grant (20110201 = 装备强化石)
  pushes.length = 0;
  const beforeItem = bagCount(p1.state.core, 20110201);
  const gItem = await fetch(`${baseUrl}/api/users/${p1.id}/grant`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ type: "item", id: 20110201, count: 12 }),
  });
  assert.equal(gItem.status, 200);
  assert.equal(bagCount(p1.state.core, 20110201), beforeItem + 12);
  assert.ok(pushes.some((x) => x.pid === p1.id && x.id === 11303), "expected live 11303 bag push");

  // Hero grant
  pushes.length = 0;
  const beforeHeroes = p1.state.core.heroes.list.length;
  const gHero = await fetch(`${baseUrl}/api/users/${p1.id}/grant`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ type: "hero", id: playableId, count: 1 }),
  });
  assert.equal(gHero.status, 200);
  assert.equal(p1.state.core.heroes.list.length, beforeHeroes + 1);
  assert.ok(pushes.some((x) => x.pid === p1.id && x.id === 12000), "expected live 12000 hero push");
  assert.ok(pushes.some((x) => x.pid === p1.id && x.id === 11101), "expected live 11101 info push");

  // Kick endpoint
  kicked.length = 0;
  const kickRes = await fetch(`${baseUrl}/api/users/${p1.id}/kick`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ reason: "维护" }),
  });
  assert.equal(kickRes.status, 200);
  assert.equal((await kickRes.json()).kicked, true);
  assert.deepEqual(kicked, [{ uid: "10001", reason: "维护" }]);

  // 11. Global runtimeSettings toggle mutates shared ref and persists to disk
  assert.equal(
    (await fetch(`${baseUrl}/api/settings`, {
      method: "PATCH",
      headers: authHeaders,
      body: JSON.stringify({ gmEnabled: "no" }),
    })).status,
    400,
  );
  const setRes = await fetch(`${baseUrl}/api/settings`, {
    method: "PATCH",
    headers: authHeaders,
    body: JSON.stringify({ gmEnabled: false, defaultAllowNewUsers: false }),
  });
  assert.equal(setRes.status, 200);
  assert.equal(runtimeSettings.gmEnabled, false);
  assert.equal(runtimeSettings.defaultAllowNewUsers, false);

  const reloadedSettings = loadRuntimeSettings(dataDir);
  assert.equal(reloadedSettings.gmEnabled, false);
  assert.equal(reloadedSettings.defaultAllowNewUsers, false);

  // Store persistence check across reload
  const reloadedStore = createStore({ dataDir });
  const rp1 = reloadedStore.getPlayer(p1.id);
  assert.equal(rp1.name, "新爱丽丝");
  assert.equal(rp1.level, 25);
  assert.equal(rp1.state.core.currency.g2o3ld, 9388);
  assert.equal(rp1.state.core.currency.c2o3in, 77777);
  assert.equal(bagCount(rp1.state.core, 20110201), beforeItem + 12);
  assert.equal(rp1.state.core.heroes.list.length, beforeHeroes + 1);
  assert.equal(reloadedStore.getAccount("10001").allowGm, undefined);

  // 12. Logout invalidates cookie
  const outRes = await fetch(`${baseUrl}/api/logout`, { method: "POST", headers: authHeaders });
  assert.equal(outRes.status, 200);
  const afterOut = await fetch(`${baseUrl}/api/overview`, { headers: { Cookie: cookie } });
  assert.equal(afterOut.status, 401);
});

test("admin-panel: login rate limit returns 429 after 10 failures within 60s", async (t) => {
  const { config, protocol } = await loadSharedFixtures();
  const dataDir = makeTempDir();
  t.after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
  const store = createStore({ dataDir });
  const srv = await startAdminServer({
    host: "127.0.0.1",
    port: 0,
    username: "admin",
    password: "CorrectPassword123",
    dataDir,
    store,
    config,
    protocol,
    log: () => {},
  });
  const baseUrl = `http://127.0.0.1:${srv.port}`;
  t.after(() => srv.close());

  for (let i = 1; i <= 10; i++) {
    const r = await fetch(`${baseUrl}/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "wrong" }),
    });
    assert.equal(r.status, 401, `attempt ${i} should be 401`);
  }

  const blocked = await fetch(`${baseUrl}/api/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "admin", password: "CorrectPassword123" }),
  });
  assert.equal(blocked.status, 429, "11th attempt must be rate-limited with 429");
  assert.ok(Number(blocked.headers.get("retry-after")) >= 1);
});
