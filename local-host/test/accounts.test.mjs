import test from "node:test";
import assert from "node:assert/strict";
import {
  ACCOUNTS_KEY,
  ACTIVE_UID_KEY,
  DEFAULT_UID,
  generateUid,
  getActiveUid,
  loadProfiles,
  makeDefaultLabel,
  mergeAccounts,
  normalizeProfile,
  removeProfile,
  resolveSavedUid,
  sanitizeServerAccounts,
  saveProfiles,
  setActiveUid,
} from "../web/accounts.js";

function makeMemoryStorage() {
  const data = new Map();
  return {
    getItem(key) {
      return data.has(String(key)) ? data.get(String(key)) : null;
    },
    setItem(key, value) {
      data.set(String(key), String(value));
    },
    removeItem(key) {
      data.delete(String(key));
    },
  };
}

test("本地档案读写只保留 uid/label/createdAt，并容错脏数据", () => {
  const storage = makeMemoryStorage();
  storage.setItem(ACCOUNTS_KEY, JSON.stringify([
    { uid: "100001", label: "主号", createdAt: "2026-12-20T00:00:00.000Z", token: "MUST_NOT_STORE" },
    { uid: "100001", label: "重复 uid" },
    { uid: "not-numeric", label: "坏 uid" },
    { uid: "200002" },
  ]));

  const profiles = loadProfiles(storage);
  assert.deepEqual(profiles.map((p) => p.uid), ["100001", "200002"]);
  assert.equal(profiles[0].label, "主号");
  assert.equal(profiles[0].createdAt, "2026-12-20T00:00:00.000Z");
  assert.equal(profiles[0].token, undefined);
  assert.equal(profiles[1].label, makeDefaultLabel("200002"));
  assert.equal(profiles[1].createdAt, "");

  const saved = saveProfiles(storage, profiles);
  assert.deepEqual(JSON.parse(storage.getItem(ACCOUNTS_KEY)), saved);
  assert.equal(saved[0].token, undefined);
});

test("损坏的 localStorage JSON 不会抛错", () => {
  const storage = makeMemoryStorage();
  storage.setItem(ACCOUNTS_KEY, "{");
  assert.deepEqual(loadProfiles(storage), []);
});

test("当前 uid 与 clean 兜底顺序：active -> 第一份档案 -> 默认 100001", () => {
  const storage = makeMemoryStorage();
  const profiles = [{ uid: "200002", label: "x", createdAt: "" }];
  assert.equal(resolveSavedUid(storage, []), DEFAULT_UID);
  assert.equal(resolveSavedUid(storage, profiles), "200002");
  assert.equal(setActiveUid(storage, "300003"), "300003");
  assert.equal(getActiveUid(storage), "300003");
  assert.equal(storage.getItem(ACTIVE_UID_KEY), "300003");
  assert.equal(resolveSavedUid(storage, profiles), "300003");
  assert.equal(setActiveUid(storage, "not-a-uid"), null);
  assert.equal(getActiveUid(storage), null);
  assert.equal(storage.getItem(ACTIVE_UID_KEY), null);
});

test("新账号 uid 是唯一数字字符串，避开本地和服务器已有 uid", () => {
  const uid = generateUid({
    now: 1700000000000,
    existingUids: ["1700000000000", "1700000000001", 100001],
  });
  assert.match(uid, /^\d+$/);
  assert.equal(uid, "1700000000002");
  assert.notEqual(uid, "1700000000000");
});

test("服务器账号投影/合并只带安全字段，不泄漏 token/cookie", () => {
  const payload = {
    ok: true,
    accounts: [
      {
        uid: "100001",
        label: "PixelTest",
        token: "SECRET_TOKEN_A",
        cookie: "SECRET_COOKIE",
        channel: "bili",
        players: [{ id: "100002", name: "PixelTest", level: 3, sex: 1, token: "SECRET_PLAYER_TOKEN" }],
      },
      {
        uid: "200002",
        label: "BlackBox",
        token: "SECRET_TOKEN_B",
        players: [{ id: "100003", name: "BlackBox", level: 1, sex: 0 }],
      },
    ],
  };
  const servers = sanitizeServerAccounts(payload);
  assert.deepEqual(servers.map((a) => a.uid), ["100001", "200002"]);
  for (const account of servers) {
    assert.equal(account.token, undefined);
    assert.equal(account.cookie, undefined);
    assert.equal(account.channel, undefined);
    for (const player of account.players) assert.equal(player.token, undefined);
  }
  const serialized = JSON.stringify(servers);
  assert.equal(serialized.includes("SECRET_TOKEN"), false);
  assert.equal(serialized.includes("SECRET_COOKIE"), false);
});

test("合并列表：本地档案保留标签/顺序，服务器独有账号排后", () => {
  const local = [
    { uid: "200002", label: "我的二档", createdAt: "t1" },
    { uid: "300003", label: "新号", createdAt: "t2" },
  ];
  const server = [
    { uid: "100001", label: "PixelTest", players: [{ id: "100002", name: "PixelTest", level: 4, sex: 1 }] },
    { uid: "200002", label: "server label", players: [{ id: "100003", name: "BlackBox", level: 1, sex: 0 }] },
  ];
  const merged = mergeAccounts(local, server);
  assert.deepEqual(merged.map((a) => a.uid), ["200002", "300003", "100001"]);
  assert.equal(merged[0].label, "我的二档");
  assert.equal(merged[0].local, true);
  assert.equal(merged[0].server, true);
  assert.equal(merged[0].players[0].name, "BlackBox");
  assert.equal(merged[1].label, "新号");
  assert.equal(merged[1].server, false);
  assert.equal(merged[1].players.length, 0);
  assert.equal(merged[2].label, "PixelTest");
  assert.equal(merged[2].local, false);
  assert.equal(merged[2].server, true);
});

test("normalizeProfile 拒绝非法 uid 且限制标签长度", () => {
  assert.equal(normalizeProfile({ uid: "abc" }), null);
  const longLabel = "x".repeat(200);
  const profile = normalizeProfile({ uid: "123456", label: longLabel });
  assert.equal(profile.label.length, 80);
});

test("removeProfile 删除匹配 uid 且不修改原数组", () => {
  const src = [
    { uid: "100001", label: "甲", createdAt: "" },
    { uid: "100002", label: "乙", createdAt: "" },
  ];
  const next = removeProfile(src, "100001");
  assert.equal(src.length, 2);
  assert.deepEqual(next.map((p) => p.uid), ["100002"]);
  assert.deepEqual(removeProfile(src, "bad").map((p) => p.uid), ["100001", "100002"]);
});
