import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const HOST_ROOT = path.resolve(TEST_DIR, "..");
const SERVER = path.join(HOST_ROOT, "server.js");
const SECRET_A = "SECRET_ACCOUNT_TOKEN_A";
const SECRET_B = "SECRET_ACCOUNT_TOKEN_B";
const SECRET_PLAYER = "SECRET_PLAYER_TOKEN";

function makeFixture(dir) {
  const storePath = path.join(dir, "store.json");
  const store = {
    version: 9,
    savedAt: "2026-12-20T10:00:00.000Z",
    accounts: {
      "100001": {
        uid: "100001", token: SECRET_A, createdAt: "2026-12-01T00:00:00.000Z",
        lastLoginAt: "2026-12-20T09:00:00.000Z", players: ["100002"],
        channel: "bili", ver: "1", platform: "android",
      },
      "200002": {
        uid: "200002", token: SECRET_B, createdAt: "2026-12-02T00:00:00.000Z",
        lastLoginAt: "2026-12-19T09:00:00.000Z", players: ["100003", "999999"],
      },
      "300003": {
        uid: "300003", token: "SECRET_EMPTY_ACCOUNT", createdAt: "2026-12-03T00:00:00.000Z",
        lastLoginAt: "", players: [],
      },
      "not-a-uid": { uid: "not-a-uid", token: "SECRET_INVALID_UID", players: [] },
    },
    players: {
      "100002": { id: "100002", uid: "100001", name: "PixelTest", level: 3, sex: 1, token: SECRET_PLAYER, state: {} },
      "100003": { id: "100003", uid: "200002", name: "BlackBox", level: 1, sex: 0, token: SECRET_PLAYER, state: {} },
    },
  };
  fs.writeFileSync(storePath, JSON.stringify(store));
  return storePath;
}

function startServer(storePath) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [SERVER, "--port", "0", "--host", "127.0.0.1", "--backend", "http://127.0.0.1:1", "--store", storePath],
      { cwd: HOST_ROOT, stdio: ["ignore", "pipe", "pipe"] }
    );
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      child.kill("SIGKILL");
      reject(new Error("test local-host did not start in time. stderr=" + stderr.slice(0, 500)));
    }, 10000);
    child.stdout.on("data", (chunk) => {
      stdout += String(chunk);
      const match = /\[local-host\] http:\/\/[^:\s]+:(\d+)\//.exec(stdout);
      if (!settled && match) {
        settled = true;
        clearTimeout(timer);
        resolve({ child, port: Number(match[1]) });
      }
    });
    child.stderr.on("data", (chunk) => {
      stderr += String(chunk);
    });
    child.once("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
    child.once("exit", (code) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(new Error("test local-host exited early: code=" + code + " stderr=" + stderr.slice(0, 500)));
    });
  });
}

function stopServer(child) {
  return new Promise((resolve) => {
    if (!child || child.exitCode !== null) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try { child.kill("SIGKILL"); } catch { /* ignore */ }
      resolve();
    }, 2000);
    timer.unref();
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try { child.kill("SIGTERM"); } catch { /* ignore */ }
  });
}

test("/__accounts 返回只读账号/存档投影，不泄漏 token/cookie/channel", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-host-accounts-"));
  const storePath = makeFixture(dir);
  const { child, port } = await startServer(storePath);
  t.after(async () => {
    await stopServer(child);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const response = await fetch("http://127.0.0.1:" + port + "/__accounts");
  assert.equal(response.status, 200);
  assert.match(response.headers.get("content-type") || "", /application\/json/);
  const body = await response.text();
  assert.equal(body.includes(SECRET_A), false);
  assert.equal(body.includes(SECRET_B), false);
  assert.equal(body.includes(SECRET_PLAYER), false);
  assert.equal(body.toLowerCase().includes("token"), false);
  assert.equal(body.includes("channel"), false);
  assert.equal(body.includes("cookie"), false);

  const data = JSON.parse(body);
  assert.equal(data.ok, true);
  assert.equal(data.savedAt, "2026-12-20T10:00:00.000Z");
  assert.deepEqual(data.accounts.map((account) => account.uid), ["100001", "200002", "300003"]);
  assert.deepEqual(data.accounts[0].players, [
    { id: "100002", name: "PixelTest", level: 3, sex: 1 },
  ]);
  assert.equal(data.accounts[0].label, "PixelTest");
  // 缺失的 999999 被忽略；200002 仍保留其真实角色。
  assert.deepEqual(data.accounts[1].players, [
    { id: "100003", name: "BlackBox", level: 1, sex: 0 },
  ]);
  assert.deepEqual(data.accounts[2].players, []);
  assert.equal(data.accounts[2].label, "账号 300003");

  const wrongMethod = await fetch("http://127.0.0.1:" + port + "/__accounts", { method: "POST" });
  assert.equal(wrongMethod.status, 405);

  const badDelete = await fetch("http://127.0.0.1:" + port + "/__accounts/__xk_social_system__", { method: "DELETE" });
  assert.equal(badDelete.status, 400);

  const wrongSubMethod = await fetch("http://127.0.0.1:" + port + "/__accounts/100001", { method: "GET" });
  assert.equal(wrongSubMethod.status, 405);

  // 后端未启动时 DELETE /__accounts/:uid 应返回 502（代理错误而非 404）。
  const proxyFail = await fetch("http://127.0.0.1:" + port + "/__accounts/100001", { method: "DELETE" });
  assert.equal(proxyFail.status, 502);
});

test("store 不存在时 /__accounts 给出 ok:false，账号门仍可用本地档案", async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-host-accounts-missing-"));
  const missing = path.join(dir, "missing-store.json");
  const { child, port } = await startServer(missing);
  t.after(async () => {
    await stopServer(child);
    fs.rmSync(dir, { recursive: true, force: true });
  });

  const response = await fetch("http://127.0.0.1:" + port + "/__accounts");
  assert.equal(response.status, 200);
  const data = await response.json();
  assert.equal(data.ok, false);
  assert.deepEqual(data.accounts, []);
  assert.match(String(data.error || ""), /store unavailable/);
});
