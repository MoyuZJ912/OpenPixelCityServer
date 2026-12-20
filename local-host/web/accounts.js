// Account/save registry for the pre-game account gate.
//
// Browser side only stores local profile metadata. Tokens are never stored here:
// the shim derives `local-token-<uid>` at login time. The same helpers are
// importable from Node tests (no DOM/window access at module scope).

export const ACCOUNTS_KEY = "xk_accounts_v1";
export const ACTIVE_UID_KEY = "xk_active_uid_v1";
export const DEFAULT_UID = "100001";

const UID_RE = /^\d+$/;
const MAX_LABEL_LENGTH = 80;

function safeStorageGet(storage, key) {
  try {
    return storage && typeof storage.getItem === "function" ? storage.getItem(key) : null;
  } catch {
    return null;
  }
}

function safeStorageSet(storage, key, value) {
  try {
    if (storage && typeof storage.setItem === "function") storage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function safeStorageRemove(storage, key) {
  try {
    if (storage && typeof storage.removeItem === "function") storage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function normalizeUid(value) {
  if (typeof value === "number" && Number.isFinite(value)) value = String(Math.trunc(value));
  if (typeof value !== "string") return "";
  const uid = value.trim();
  return UID_RE.test(uid) ? uid : "";
}

export function makeDefaultLabel(uid) {
  const text = String(uid || "");
  return "账号 " + (text ? text.slice(-6) : "");
}

function normalizeLabel(label, uid) {
  const text = typeof label === "string" ? label.trim() : "";
  return (text || makeDefaultLabel(uid)).slice(0, MAX_LABEL_LENGTH);
}

export function normalizeProfile(raw) {
  if (!raw || typeof raw !== "object") return null;
  const uid = normalizeUid(raw.uid);
  if (!uid) return null;
  return {
    uid,
    label: normalizeLabel(raw.label, uid),
    createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
  };
}

export function loadProfiles(storage) {
  const raw = safeStorageGet(storage, ACCOUNTS_KEY);
  if (!raw) return [];
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const seen = new Set();
  const out = [];
  for (const item of parsed) {
    const profile = normalizeProfile(item);
    if (!profile || seen.has(profile.uid)) continue;
    seen.add(profile.uid);
    out.push(profile);
  }
  return out;
}

export function saveProfiles(storage, profiles) {
  const seen = new Set();
  const out = [];
  for (const item of Array.isArray(profiles) ? profiles : []) {
    const profile = normalizeProfile(item);
    if (!profile || seen.has(profile.uid)) continue;
    seen.add(profile.uid);
    out.push(profile);
  }
  safeStorageSet(storage, ACCOUNTS_KEY, JSON.stringify(out));
  return out;
}

export function removeProfile(profiles, uid) {
  const target = normalizeUid(uid);
  if (!target) return Array.isArray(profiles) ? profiles.slice() : [];
  return (Array.isArray(profiles) ? profiles : []).filter((p) => normalizeUid(p && p.uid) !== target);
}

export function getActiveUid(storage) {
  return normalizeUid(safeStorageGet(storage, ACTIVE_UID_KEY)) || null;
}

export function setActiveUid(storage, uid) {
  const normalized = normalizeUid(uid);
  if (!normalized) {
    safeStorageRemove(storage, ACTIVE_UID_KEY);
    return null;
  }
  safeStorageSet(storage, ACTIVE_UID_KEY, normalized);
  return normalized;
}

/** Used by the compatibility ?clean=1 path: active -> first local -> default. */
export function resolveSavedUid(storage, profiles) {
  return getActiveUid(storage) || (Array.isArray(profiles) && profiles[0] && profiles[0].uid) || DEFAULT_UID;
}

export function generateUid({ existingUids = [], now = Date.now() } = {}) {
  const used = new Set();
  for (const value of Array.isArray(existingUids) ? existingUids : []) {
    const uid = normalizeUid(value);
    if (uid) used.add(uid);
  }
  const numericNow = Number(now);
  let n = Number.isFinite(numericNow) && numericNow > 0 ? Math.trunc(numericNow) : Math.trunc(Date.now());
  if (!Number.isFinite(n) || n <= 0) n = 1;
  let uid = String(n);
  while (used.has(uid)) {
    n += 1;
    uid = String(n);
  }
  return uid;
}

function normalizePlayers(players) {
  const out = [];
  for (const item of Array.isArray(players) ? players : []) {
    if (!item || typeof item !== "object") continue;
    const id = item.id == null ? "" : String(item.id);
    if (!id) continue;
    const level = Number(item.level);
    const sex = Number(item.sex);
    out.push({
      id,
      name: typeof item.name === "string" ? item.name : "",
      level: Number.isFinite(level) ? level : 0,
      sex: Number.isFinite(sex) ? sex : 0,
    });
  }
  return out;
}

/** Only allow-list fields ever reach the page. Never copy token/cookie fields. */
export function sanitizeServerAccounts(payload) {
  const list = Array.isArray(payload)
    ? payload
    : payload && Array.isArray(payload.accounts)
      ? payload.accounts
      : [];
  const seen = new Set();
  const out = [];
  for (const raw of list) {
    if (!raw || typeof raw !== "object") continue;
    const uid = normalizeUid(raw.uid);
    if (!uid || seen.has(uid)) continue;
    seen.add(uid);
    const players = normalizePlayers(raw.players);
    const firstName = players.find((player) => player.name)?.name || "";
    out.push({
      uid,
      label: normalizeLabel(raw.label || firstName, uid),
      createdAt: typeof raw.createdAt === "string" ? raw.createdAt : "",
      lastLoginAt: typeof raw.lastLoginAt === "string" ? raw.lastLoginAt : "",
      players,
    });
  }
  return out;
}

/**
 * Merge local profiles with server-known accounts. Local profiles keep their
 * order and labels; server-only accounts follow in numeric UID order.
 */
export function mergeAccounts(profiles, serverAccounts) {
  const servers = sanitizeServerAccounts(serverAccounts);
  const serverByUid = new Map(servers.map((account) => [account.uid, account]));
  const localProfiles = [];
  const seen = new Set();
  for (const raw of Array.isArray(profiles) ? profiles : []) {
    const profile = normalizeProfile(raw);
    if (!profile || seen.has(profile.uid)) continue;
    seen.add(profile.uid);
    localProfiles.push(profile);
  }
  const out = [];
  for (const profile of localProfiles) {
    const server = serverByUid.get(profile.uid);
    out.push({
      uid: profile.uid,
      label: profile.label,
      createdAt: profile.createdAt || (server && server.createdAt) || "",
      lastLoginAt: (server && server.lastLoginAt) || "",
      players: server ? server.players : [],
      local: true,
      server: Boolean(server),
    });
  }
  const extras = servers
    .filter((server) => !seen.has(server.uid))
    .sort((a, b) => Number(a.uid) - Number(b.uid) || a.uid.localeCompare(b.uid));
  for (const server of extras) {
    out.push({
      uid: server.uid,
      label: server.label,
      createdAt: server.createdAt,
      lastLoginAt: server.lastLoginAt,
      players: server.players,
      local: false,
      server: true,
    });
  }
  return out;
}
