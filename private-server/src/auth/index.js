// Dispatch 账号密码与 Token 鉴权服务（零外部依赖，仅使用 node: 内置模块）。
//
// 导出：
//   hashPassword(password) -> "scrypt$<saltHex>$<hashHex>"
//   verifyPassword(password, stored) -> boolean
//   generateRandomPassword(length = 18) -> string
//   loadOrCreateAuthSecret(dataDir, configuredSecret) -> string
//   createAuthService({ store, secret, tokenTtlSec = 604800, allowRegister = true, log })

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const SCRYPT_KEYLEN = 64;
const SCRYPT_SALT_BYTES = 16;
const USERNAME_RE = /^[a-zA-Z0-9_-]{3,32}$/;
const HEX_RE = /^[0-9a-f]+$/i;
const PASSWORD_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
const UID_BASE = 10_000_000;
const RESERVED_META_KEYS = new Set([
  "uid",
  "auth",
  "password",
  "passwordHash",
  "token",
  "players",
  "banned",
  "allowGm",
  "createdAt",
  "lastLoginAt",
  "__proto__",
  "constructor",
  "prototype",
]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function writeSecretFileAtomic(filePath, payloadText) {
  const dir = path.dirname(filePath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(filePath)}.${process.pid}.${crypto.randomUUID()}.tmp`);
  let fd;
  let renamed = false;
  try {
    fd = fs.openSync(tmp, "wx", 0o600);
    fs.writeFileSync(fd, payloadText, "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = undefined;
    fs.renameSync(tmp, filePath);
    renamed = true;
    try {
      fs.chmodSync(filePath, 0o600);
    } catch {
      // 某些文件系统不支持 chmod，忽略。
    }
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch {}
    }
    if (!renamed) {
      try { fs.unlinkSync(tmp); } catch {}
    }
  }
}

export function hashPassword(password) {
  if (typeof password !== "string" || password.length === 0) {
    throw new TypeError("hashPassword: password must be a non-empty string");
  }
  const salt = crypto.randomBytes(SCRYPT_SALT_BYTES);
  const derived = crypto.scryptSync(password, salt, SCRYPT_KEYLEN);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

export function verifyPassword(password, stored) {
  if (typeof password !== "string" || typeof stored !== "string") return false;
  const parts = stored.split("$");
  if (parts.length !== 3 || parts[0] !== "scrypt") return false;
  const [, saltHex, hashHex] = parts;
  if (
    saltHex.length === 0 ||
    hashHex.length === 0 ||
    saltHex.length % 2 !== 0 ||
    hashHex.length % 2 !== 0 ||
    !HEX_RE.test(saltHex) ||
    !HEX_RE.test(hashHex)
  ) {
    return false;
  }
  let salt;
  let expected;
  try {
    salt = Buffer.from(saltHex, "hex");
    expected = Buffer.from(hashHex, "hex");
    if (salt.length === 0 || expected.length === 0) return false;
    const actual = crypto.scryptSync(password, salt, expected.length);
    if (actual.length !== expected.length) return false;
    return crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export function generateRandomPassword(length = 18) {
  const n = Number(length);
  if (!Number.isInteger(n) || n < 1) {
    throw new TypeError("generateRandomPassword: length must be a positive integer");
  }
  const alphaLen = PASSWORD_ALPHABET.length;
  const maxUnbiased = Math.floor(256 / alphaLen) * alphaLen;
  let out = "";
  while (out.length < n) {
    const bytes = crypto.randomBytes(Math.max(n - out.length, 16));
    for (let i = 0; i < bytes.length && out.length < n; i++) {
      const b = bytes[i];
      if (b < maxUnbiased) {
        out += PASSWORD_ALPHABET[b % alphaLen];
      }
    }
  }
  return out;
}

export function loadOrCreateAuthSecret(dataDir, configuredSecret) {
  if (typeof configuredSecret === "string" && configuredSecret.trim().length > 0) {
    return configuredSecret.trim();
  }
  if (typeof dataDir !== "string" || dataDir.trim() === "") {
    throw new TypeError("loadOrCreateAuthSecret: dataDir is required when secret is empty");
  }
  const filePath = path.join(path.resolve(dataDir), "auth-secret.json");
  if (fs.existsSync(filePath)) {
    const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (isPlainObject(raw) && typeof raw.secret === "string" && raw.secret.trim().length > 0) {
      return raw.secret.trim();
    }
    throw new Error(`invalid auth secret file: ${filePath}`);
  }
  const secret = crypto.randomBytes(32).toString("hex");
  writeSecretFileAtomic(
    filePath,
    `${JSON.stringify({ secret, createdAt: new Date().toISOString() }, null, 2)}\n`,
  );
  return secret;
}

function hmacBase64Url(input, secret) {
  return crypto.createHmac("sha256", secret).update(input, "utf8").digest("base64url");
}

function hmacBuffer(input, secret) {
  return crypto.createHmac("sha256", secret).update(input, "utf8").digest();
}

function sanitizeMeta(meta) {
  if (!isPlainObject(meta)) return {};
  const out = {};
  for (const [k, v] of Object.entries(meta)) {
    if (RESERVED_META_KEYS.has(k) || v === undefined) continue;
    out[k] = v;
  }
  return out;
}

function validatePasswordRange(password) {
  return typeof password === "string" && password.length >= 6 && password.length <= 128;
}

export function createAuthService({
  store,
  secret,
  tokenTtlSec = 604800,
  allowRegister = true,
  log,
} = {}) {
  if (typeof secret !== "string" || secret.length === 0) {
    throw new Error("createAuthService: non-empty secret is required");
  }
  const ttl = Number(tokenTtlSec);
  if (!Number.isFinite(ttl) || ttl <= 0) {
    throw new Error("createAuthService: tokenTtlSec must be a positive number");
  }
  const ttlSec = Math.floor(ttl);
  const logFn = typeof log === "function" ? log : () => {};
  const safeLog = (...args) => {
    try { logFn(...args); } catch {}
  };

  const usernameIndex = new Map();

  function loadIndexFromStoreFile() {
    if (!store || typeof store.stats !== "function") return;
    let file;
    try {
      file = store.stats()?.file;
    } catch {
      return;
    }
    if (!file || !fs.existsSync(file)) return;
    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
      return;
    }
    const accounts = isPlainObject(parsed?.accounts) ? parsed.accounts : {};
    for (const [key, acc] of Object.entries(accounts)) {
      if (!isPlainObject(acc)) continue;
      const uid = typeof acc.uid === "string" && acc.uid ? acc.uid : key;
      if (!uid || uid.startsWith("__")) continue;
      const lower = typeof acc.auth?.usernameLower === "string"
        ? acc.auth.usernameLower
        : typeof acc.auth?.username === "string"
          ? acc.auth.username.toLowerCase()
          : "";
      if (lower) usernameIndex.set(lower, String(uid));
    }
  }

  loadIndexFromStoreFile();

  function resolveAccountByUsername(usernameLower) {
    const uid = usernameIndex.get(usernameLower);
    if (!uid || !store || typeof store.getAccount !== "function") return null;
    const acc = store.getAccount(uid);
    if (!acc) {
      usernameIndex.delete(usernameLower);
      return null;
    }
    const actualLower = typeof acc.auth?.usernameLower === "string"
      ? acc.auth.usernameLower
      : typeof acc.auth?.username === "string"
        ? acc.auth.username.toLowerCase()
        : "";
    if (actualLower !== usernameLower) {
      usernameIndex.delete(usernameLower);
      return null;
    }
    return acc;
  }

  function issueToken({ uid, username }) {
    const nowSec = Math.floor(Date.now() / 1000);
    const exp = nowSec + ttlSec;
    const payload = {
      uid: String(uid),
      username: typeof username === "string" ? username : "",
      iat: nowSec,
      exp,
    };
    const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sigB64 = hmacBase64Url(payloadB64, secret);
    return { token: `${payloadB64}.${sigB64}`, expiresAt: exp };
  }

  function signToken({ uid, username } = {}) {
    if (uid === undefined || uid === null || String(uid).trim() === "") {
      throw new Error("signToken: uid is required");
    }
    return issueToken({ uid: String(uid).trim(), username }).token;
  }

  function verifyToken(token) {
    if (typeof token !== "string" || token.length === 0) {
      return { ok: false, reason: "missing_token" };
    }
    const parts = token.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      return { ok: false, reason: "malformed_token" };
    }
    const [payloadB64, sigB64] = parts;
    if (!/^[A-Za-z0-9_-]+$/.test(payloadB64) || !/^[A-Za-z0-9_-]+$/.test(sigB64)) {
      return { ok: false, reason: "malformed_token" };
    }
    const expectedDigest = hmacBuffer(payloadB64, secret);
    let actualDigest;
    try {
      actualDigest = Buffer.from(sigB64, "base64url");
    } catch {
      return { ok: false, reason: "malformed_token" };
    }
    if (actualDigest.length !== expectedDigest.length || !crypto.timingSafeEqual(actualDigest, expectedDigest)) {
      return { ok: false, reason: "invalid_signature" };
    }
    let payload;
    try {
      payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    } catch {
      return { ok: false, reason: "invalid_payload" };
    }
    if (
      !isPlainObject(payload) ||
      typeof payload.uid !== "string" ||
      payload.uid.length === 0 ||
      typeof payload.exp !== "number" ||
      !Number.isFinite(payload.exp)
    ) {
      return { ok: false, reason: "invalid_payload" };
    }
    const nowSec = Math.floor(Date.now() / 1000);
    if (nowSec >= payload.exp) {
      return { ok: false, reason: "expired" };
    }
    if (typeof store?.getAccount === "function") {
      const acc = store.getAccount(payload.uid);
      if (acc && acc.banned === true) {
        return { ok: false, reason: "account_banned" };
      }
      const pwUpdatedMs = Number(acc?.auth?.updatedAt || 0);
      if (pwUpdatedMs > 0 && typeof payload.iat === "number" && payload.iat * 1000 < pwUpdatedMs - 1000) {
        return { ok: false, reason: "token_revoked" };
      }
    }
    return {
      ok: true,
      uid: payload.uid,
      username: typeof payload.username === "string" ? payload.username : "",
      exp: payload.exp,
    };
  }

  function allocateUid() {
    for (let i = 0; i < 1000; i++) {
      const seq = store.nextId("account");
      const uid = String(UID_BASE + seq);
      if (typeof store.getAccount !== "function" || !store.getAccount(uid)) {
        return uid;
      }
    }
    throw new Error("failed to allocate unique account uid");
  }

  function register(rawUsername, password, meta) {
    if (!allowRegister) {
      return { ok: false, status: 403, error: "registration disabled" };
    }
    if (!store || typeof store.getOrCreateAccount !== "function" || typeof store.saveAccount !== "function" || typeof store.nextId !== "function") {
      return { ok: false, status: 503, error: "store unavailable" };
    }
    const username = typeof rawUsername === "string" ? rawUsername.trim() : "";
    if (!USERNAME_RE.test(username)) {
      return { ok: false, status: 400, error: "username must be 3-32 chars of [a-zA-Z0-9_-]" };
    }
    if (!validatePasswordRange(password)) {
      return { ok: false, status: 400, error: "password must be 6-128 characters" };
    }
    const usernameLower = username.toLowerCase();
    if (resolveAccountByUsername(usernameLower)) {
      return { ok: false, status: 409, error: "username already exists" };
    }
    const uid = allocateUid();
    const acc = store.getOrCreateAccount(uid, sanitizeMeta(meta));
    acc.username = username;
    acc.auth = {
      username,
      usernameLower,
      passwordHash: hashPassword(password),
      createdAt: Date.now(),
    };
    store.saveAccount(acc);
    usernameIndex.set(usernameLower, uid);
    const { token, expiresAt } = issueToken({ uid, username });
    safeLog(`[auth] registered uid=${uid} username=${username}`);
    return {
      ok: true,
      status: 201,
      uid,
      username,
      token,
      expiresAt,
    };
  }

  function login(rawUsername, password) {
    if (!store || typeof store.getAccount !== "function") {
      return { ok: false, status: 503, error: "store unavailable" };
    }
    const username = typeof rawUsername === "string" ? rawUsername.trim() : "";
    if (!username || typeof password !== "string" || password.length === 0) {
      return { ok: false, status: 400, error: "username and password are required" };
    }
    const acc = resolveAccountByUsername(username.toLowerCase());
    const storedHash = acc?.auth?.passwordHash;
    const dummyHash = "scrypt$16384$8$1$00000000000000000000000000000000$00000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000";
    const okPw = verifyPassword(password, storedHash || dummyHash);
    if (!acc || !storedHash || !okPw) {
      return { ok: false, status: 401, error: "invalid username or password" };
    }
    if (acc.banned === true) {
      return { ok: false, status: 403, error: "account is banned" };
    }
    acc.lastLoginAt = Date.now();
    if (typeof store.saveAccount === "function") store.saveAccount(acc);
    const canonicalName = acc.auth?.username || acc.username || username;
    const { token, expiresAt } = issueToken({ uid: String(acc.uid), username: canonicalName });
    safeLog(`[auth] login uid=${acc.uid} username=${canonicalName}`);
    return {
      ok: true,
      status: 200,
      uid: String(acc.uid),
      username: canonicalName,
      token,
      expiresAt,
    };
  }

  function setUserPassword(account, newPassword) {
    if (!isPlainObject(account) || !account.uid) {
      throw new TypeError("setUserPassword: valid account with uid is required");
    }
    if (!validatePasswordRange(newPassword)) {
      throw new Error("password must be 6-128 characters");
    }
    if (!store || typeof store.saveAccount !== "function") {
      throw new Error("setUserPassword: store unavailable");
    }
    const existing = isPlainObject(account.auth) ? account.auth : {};
    const username = typeof existing.username === "string" && existing.username
      ? existing.username
      : typeof account.username === "string" && account.username
        ? account.username
        : String(account.uid);
    const usernameLower = username.toLowerCase();
    const mappedUid = usernameIndex.get(usernameLower);
    if (mappedUid && mappedUid !== String(account.uid)) {
      const other = typeof store.getAccount === "function" ? store.getAccount(mappedUid) : null;
      if (other) {
        throw new Error("username already taken by another account");
      }
    }
    const now = Date.now();
    account.auth = {
      ...existing,
      username,
      usernameLower,
      passwordHash: hashPassword(newPassword),
      createdAt: existing.createdAt ?? now,
      updatedAt: now,
    };
    usernameIndex.set(usernameLower, String(account.uid));
    store.saveAccount(account);
  }

  return {
    signToken,
    verifyToken,
    register,
    login,
    setUserPassword,
  };
}
