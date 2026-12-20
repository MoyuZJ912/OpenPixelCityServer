#!/usr/bin/env node
// verifier-2 代码审查辅助：真实调用四组 register，统计注册/重复/越界/ws-auth/假回包嫌疑。
// 输出 registry-audit.json。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "../../..");
const SERVER_DIR = path.join(ROOT, "private-server");
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(ROOT, ".."));
const GROUPS = ["core", "battle", "social", "economy"];
const WS_AUTH = [10000, 10001, 10002, 10004, 10005, 10006, 11716];
const PUSH_ONLY = [10003];

const proto = JSON.parse(fs.readFileSync(path.join(PROJECT_ROOT, "_meta", "xkpro.decoded.json"), "utf8"));
const c1 = proto.c1tos2 || {};
const s1 = proto.s1toc2 || {};
const groupAssignment = JSON.parse(fs.readFileSync(path.join(ROOT, "integration", "protocol-usage", "group-assignment.json"), "utf8"));
const assigned = new Map();
for (const [g, ids] of Object.entries(groupAssignment.groups || {})) for (const id of ids) assigned.set(Number(id), g);
for (const id of groupAssignment.ws_auth || []) assigned.set(Number(id), "ws_auth");

const config = { get: () => null, names: () => [], has: () => false, all: () => ({}), source: () => "audit-stub" };
const store = {
  savePlayer() {}, saveAccount() {}, getPlayer() { return null; }, getAccount() { return null; },
  listPlayers() { return []; }, createPlayer() { return null; }, flush() {}, stats() { return { accounts: 0, players: 0 }; },
};
const protocol = {
  c1tos2: new Map(Object.entries(c1).map(([k, v]) => [Number(k), v])),
  s1toc2: new Map(Object.entries(s1).map(([k, v]) => [Number(k), v])),
};
const deps = { store, config, protocol, projectRoot: PROJECT_ROOT, log: () => {} };

const records = [];
const duplicates = [];
const perGroup = {};
const dispatch = {
  register(id, fn, info = {}) {
    const prev = records.find((r) => r.id === Number(id));
    if (prev) duplicates.push({
      id: Number(id),
      first: { group: prev.group, path: prev.path, status: prev.status, note: prev.note },
      second: { group: currentGroup, path: info.path || "unknown", status: info.status || "implemented", note: info.note || "" },
    });
    records.push({ id: Number(id), group: currentGroup, status: info.status || "implemented", path: info.path || "unknown", note: info.note || "", fn });
  },
};
let currentGroup = "";

for (const g of GROUPS) {
  currentGroup = g;
  perGroup[g] = { ok: false, registerReached: 0 };
  try {
    const url = pathToFileURL(path.join(SERVER_DIR, "src", "systems", g, "index.js")).href + `?audit=${Date.now()}`;
    const mod = await import(url);
    const regFn = mod.default && mod.default.register ? mod.default.register : mod.register;
    if (typeof regFn !== "function") throw new Error("no register()");
    const before = records.length;
    await regFn(dispatch, deps);
    perGroup[g] = { ok: true, registerReached: records.length - before };
  } catch (e) {
    perGroup[g] = { ok: false, error: e && e.stack ? e.stack : String(e) };
  }
}

const byStatus = {};
const byGroup = {};
const byPath = {};
const suspiciousNoCtx = [];
const missingFields = [];
const outOfAssignment = [];
const notInC1 = [];
const wsAuthRegistered = [];
const pushRegistered = [];

for (const r of records) {
  byStatus[r.status] = (byStatus[r.status] || 0) + 1;
  byGroup[r.group] = (byGroup[r.group] || 0) + 1;
  byPath[r.path] = (byPath[r.path] || 0) + 1;
  if (!c1[String(r.id)]) notInC1.push({ id: r.id, group: r.group, path: r.path });
  if (WS_AUTH.includes(r.id)) wsAuthRegistered.push({ id: r.id, group: r.group, path: r.path });
  if (PUSH_ONLY.includes(r.id)) pushRegistered.push({ id: r.id, group: r.group, path: r.path });
  const g = assigned.get(r.id);
  if (g && g !== r.group) outOfAssignment.push({ id: r.id, registeredBy: r.group, assignedTo: g, path: r.path });
  // 写死回包嫌疑：implemented 且函数源里完全不引用 ctx
  let src = "";
  try { src = r.fn.toString(); } catch { src = ""; }
  const usesCtx = /\bctx\b/.test(src);
  const usesPlayerState = /ctx\.player|ctx\.store|ctx\.data|ctx\.config|ctx\.send|ctx\.reply|ctx\.success/.test(src);
  r.srcLen = src.length;
  r.usesCtx = usesCtx;
  r.usesPlayerState = usesPlayerState;
  if (r.status === "implemented" && !usesCtx) {
    suspiciousNoCtx.push({ id: r.id, group: r.group, path: r.path, note: r.note, src: src.slice(0, 500) });
  }
  if (r.status === "implemented" && !usesPlayerState && usesCtx) {
    missingFields.push({ id: r.id, group: r.group, path: r.path, note: r.note, src: src.slice(0, 500) });
  }
}

let coverage = null;
try { coverage = JSON.parse(fs.readFileSync(path.join(__dirname, "coverage-live.json"), "utf8")); } catch { /* optional */ }
let coverageDiff = null;
if (coverage) {
  const covReg = new Map(coverage.protocols.filter((p) => p.registered).map((p) => [p.id, p]));
  const mine = new Map(records.map((r) => [r.id, r]));
  const onlyMine = [...mine.keys()].filter((id) => !covReg.has(id));
  const onlyCov = [...covReg.keys()].filter((id) => !mine.has(id));
  const statusMismatch = [];
  const pathMismatch = [];
  for (const [id, r] of mine) {
    const c = covReg.get(id);
    if (!c) continue;
    if (c.status !== r.status) statusMismatch.push({ id, mine: r.status, coverage: c.status });
    if (c.path !== r.path) pathMismatch.push({ id, mine: r.path, coverage: c.path });
  }
  coverageDiff = { coverageRegistered: covReg.size, mineRegistered: mine.size, onlyMine, onlyCov, statusMismatch, pathMismatch };
}

const out = {
  generatedAt: new Date().toISOString(),
  files: {
    protocol: path.join(PROJECT_ROOT, "_meta", "xkpro.decoded.json"),
    groups: GROUPS,
  },
  perGroup,
  counts: {
    registeredTotal: records.length,
    distinctIds: new Set(records.map((r) => r.id)).size,
    byStatus,
    byGroup,
    byPath,
    duplicateCount: duplicates.length,
    notInC1Count: notInC1.length,
    wsAuthRegisteredCount: wsAuthRegistered.length,
    pushRegisteredCount: pushRegistered.length,
    outOfAssignmentCount: outOfAssignment.length,
    suspiciousNoCtxCount: suspiciousNoCtx.length,
    suspiciousNoPlayerStateCount: missingFields.length,
  },
  duplicates,
  notInC1,
  wsAuthRegistered,
  pushRegistered,
  outOfAssignment,
  suspiciousNoCtx,
  suspiciousNoPlayerState: missingFields,
  coverageDiff,
  handlers: records.map(({ fn, ...rest }) => rest),
};
fs.writeFileSync(path.join(__dirname, "registry-audit.json"), JSON.stringify(out, null, 2));
console.log(JSON.stringify(out.counts, null, 2));
console.log("duplicates:", JSON.stringify(duplicates));
console.log("wsAuth:", JSON.stringify(wsAuthRegistered));
console.log("notInC1:", JSON.stringify(notInC1));
console.log("perGroup:", JSON.stringify(perGroup));
console.log("coverageDiff:", JSON.stringify(coverageDiff && { ...coverageDiff, statusMismatch: coverageDiff.statusMismatch.slice(0, 10), pathMismatch: coverageDiff.pathMismatch.slice(0, 10) }));
