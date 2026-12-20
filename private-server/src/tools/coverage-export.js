#!/usr/bin/env node
// 协议覆盖导出：真实加载 codec/config/storage/dispatch，执行系统组 registerAll，
// 输出每个 c1tos2 协议的注册状态、handler 路径、回包 schema 与客户端使用提示。
//
// 用法：
//   node src/tools/coverage-export.js                         # JSON 到 stdout
//   node src/tools/coverage-export.js --out file.json          # 写文件
//   node src/tools/coverage-export.js --root <指尖像素城目录>   # 指定项目根
//   node src/tools/coverage-export.js --strict                 # 注册失败时退出码 1
//
// 设计要点：codec/config/storage/systems 可能仍在由其他 worker 实现，任何动态 import
// 失败都不终止导出；按契约用 fallback 对象继续执行，并在 registration.warnings 中如实报告。

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const DEFAULT_SERVER_ROOT = path.resolve(__dirname, "../..");
export const DEFAULT_PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(DEFAULT_SERVER_ROOT, "..", ".."));
export const DEFAULT_USAGE_PATH = path.resolve(DEFAULT_SERVER_ROOT, "../integration/protocol-usage.json");
export const DEFAULT_GROUP_PATH = path.resolve(DEFAULT_SERVER_ROOT, "../integration/protocol-usage/group-assignment.json");

const GROUP_NAMES = ["core", "battle", "social", "economy"];
// ws 网关特判实现（不在 systems dispatch 注册表）：握手/心跳/登录/建角/进角。
const WS_AUTH_HANDLED = new Set([10000, 10002, 10004, 10005, 10006, 11716]);

function errorText(e) {
  return e && e.stack ? String(e.stack) : String(e);
}

async function tryImport(file) {
  try {
    const url = pathToFileURL(file).href + `?coverage=${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    return { mod: await import(url), error: null };
  } catch (e) {
    return { mod: null, error: errorText(e) };
  }
}

export function parseProtocolFallback(protoPath) {
  const raw = JSON.parse(fs.readFileSync(protoPath, "utf8"));
  const toMap = (obj) => new Map(Object.entries(obj || {}).map(([k, v]) => [Number(k), v]));
  return { c1tos2: toMap(raw.c1tos2), s1toc2: toMap(raw.s1toc2), raw };
}

function makeConfigFallback() {
  return {
    get: () => null,
    names: () => [],
    has: () => false,
    all: () => ({}),
    source: () => "fallback:missing",
  };
}

// 契约 §2.5 的最小内存实现，仅在 storage/index.js 暂不可用时使用。
export function makeMemoryStore() {
  const accounts = new Map();
  const players = new Map();
  const counters = new Map();
  let nextPlayer = 100001;
  const nowSec = () => Math.floor(Date.now() / 1000);
  const store = {
    accounts,
    players,
    getOrCreateAccount(uid, meta = {}) {
      const key = String(uid);
      let a = accounts.get(key);
      if (!a) {
        a = {
          uid: key,
          token: `local-token-${key}`,
          createdAt: nowSec(),
          lastLoginAt: nowSec(),
          players: [],
          ...meta,
        };
        accounts.set(key, a);
      } else if (meta && typeof meta === "object") {
        Object.assign(a, meta);
      }
      a.lastLoginAt = nowSec();
      return a;
    },
    getAccount(uid) {
      return accounts.get(String(uid)) || null;
    },
    saveAccount(a) {
      if (a && a.uid !== undefined) accounts.set(String(a.uid), a);
      return a;
    },
    listPlayers(uid) {
      const a = accounts.get(String(uid));
      if (!a) return [];
      return (a.players || []).map((id) => players.get(Number(id))).filter(Boolean);
    },
    createPlayer(uid, { name, sex } = {}) {
      const key = String(uid);
      const account = store.getOrCreateAccount(key);
      const id = nextPlayer++;
      const player = {
        id,
        uid: key,
        name: name || `Player${id}`,
        sex: sex === undefined ? 1 : sex,
        level: 1,
        exp: 0,
        createdAt: nowSec(),
        lastLoginAt: nowSec(),
        openTime: nowSec(),
        loginCount: 1,
        state: {},
      };
      players.set(id, player);
      if (!Array.isArray(account.players)) account.players = [];
      account.players.push(id);
      return player;
    },
    getPlayer(id) {
      return players.get(Number(id)) || null;
    },
    savePlayer(p) {
      if (p && p.id !== undefined) players.set(Number(p.id), p);
      return p;
    },
    deletePlayer(id) {
      const p = players.get(Number(id));
      if (!p) return false;
      players.delete(Number(id));
      const a = accounts.get(String(p.uid));
      if (a && Array.isArray(a.players)) a.players = a.players.filter((x) => Number(x) !== Number(id));
      return true;
    },
    nextId(kind = "player") {
      if (kind === "player") return nextPlayer++;
      const n = (counters.get(kind) || 0) + 1;
      counters.set(kind, n);
      return n;
    },
    flush() {
      return true;
    },
    stats() {
      return { accounts: accounts.size, players: players.size, file: "memory" };
    },
    reset() {
      accounts.clear();
      players.clear();
      counters.clear();
      nextPlayer = 100001;
    },
  };
  return store;
}

function summarizeUsage(entries, maxSnippets = 3, maxChars = 240) {
  const kinds = {};
  const controllers = new Map();
  const snippets = [];
  const seen = new Set();
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!Array.isArray(entry)) continue;
    const kind = String(entry[0] ?? "unknown");
    const text = String(entry[1] ?? "").replace(/\s+/g, " ").trim();
    kinds[kind] = (kinds[kind] || 0) + 1;
    const re = /\b([A-Z][A-Za-z0-9_]{2,40})\b/g;
    let m;
    while ((m = re.exec(text))) {
      if (/(Ctrl|Mdl|View|Const|Item|Mgr|Sys|Com|UI)$/.test(m[1])) {
        controllers.set(m[1], (controllers.get(m[1]) || 0) + 1);
      }
    }
    if (text && !seen.has(kind + "\u0000" + text) && snippets.length < maxSnippets) {
      seen.add(kind + "\u0000" + text);
      snippets.push({ kind, text: text.length > maxChars ? text.slice(0, maxChars) + "…" : text });
    }
  }
  return {
    kinds,
    controllers: [...controllers.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 12).map(([name]) => name),
    snippets,
  };
}

function fieldSummary(fields) {
  if (!Array.isArray(fields)) return [];
  return fields.map((f) => (f.type === "array" ? `${f.name}:array<${(f.fields || []).map((x) => x.name).join(",")}>` : `${f.name}:${f.type}`));
}

/**
 * 执行注册并返回覆盖数据。
 * 注意：不写任何项目文件；storage 真实实现时使用系统临时目录，结束后清理。
 */
export async function collectCoverage(options = {}) {
  const serverRoot = path.resolve(options.serverRoot || DEFAULT_SERVER_ROOT);
  const projectRoot = path.resolve(options.projectRoot || DEFAULT_PROJECT_ROOT);
  const protoPath = path.resolve(options.protocolPath || path.join(projectRoot: "<game-root>", "_meta", "xkpro.decoded.json"));
  const usagePath = path.resolve(options.usagePath || DEFAULT_USAGE_PATH);
  const groupPath = path.resolve(options.groupPath || DEFAULT_GROUP_PATH);
  const log = typeof options.log === "function" ? options.log : () => {};
  const warnings = [];
  const modules = {};

  if (!fs.existsSync(protoPath)) throw new Error(`protocol table not found: ${protoPath}`);

  // ---------- 1. codec / protocol ----------
  let protocol = null;
  const codecEntry = path.join(serverRoot, "src", "codec", "index.js");
  if (fs.existsSync(codecEntry)) {
    const { mod, error } = await tryImport(codecEntry);
    if (mod && typeof mod.loadProtocol === "function") {
      try {
        protocol = mod.loadProtocol(protoPath);
        if (!protocol || !(protocol.c1tos2 instanceof Map) || !(protocol.s1toc2 instanceof Map)) {
          throw new Error("loadProtocol returned invalid shape (c1tos2/s1toc2 must be Map)");
        }
        modules.protocol = "codec.loadProtocol";
      } catch (e) {
        warnings.push(`codec.loadProtocol 失败，改用协议表直接解析: ${errorText(e)}`);
        protocol = null;
      }
    } else {
      warnings.push(`codec/index.js 不可用: ${error || "missing loadProtocol"}`);
    }
  } else {
    warnings.push("codec/index.js 尚未实现，直接解析 _meta/xkpro.decoded.json");
  }
  if (!protocol) {
    protocol = parseProtocolFallback(protoPath);
    modules.protocol = "fallback:xkpro.decoded.json";
  }
  if (options.protocol) {
    protocol = options.protocol;
    modules.protocol = "injected";
  }

  // ---------- 2. config ----------
  let config = null;
  const configEntry = path.join(serverRoot, "src", "config", "index.js");
  if (fs.existsSync(configEntry)) {
    const { mod, error } = await tryImport(configEntry);
    if (mod && typeof mod.loadConfigs === "function") {
      try {
        config = await mod.loadConfigs(projectRoot);
        if (!config || typeof config.get !== "function" || typeof config.names !== "function") {
          throw new Error("loadConfigs returned invalid shape");
        }
        modules.config = "config.loadConfigs";
      } catch (e) {
        warnings.push(`config.loadConfigs 失败，改用空配置 stub: ${errorText(e)}`);
        config = null;
      }
    } else {
      warnings.push(`config/index.js 不可用: ${error || "missing loadConfigs"}`);
    }
  } else {
    warnings.push("config/index.js 尚未实现，使用空配置 stub");
  }
  if (!config) {
    config = makeConfigFallback();
    modules.config = "fallback:empty-config";
  }

  // ---------- 3. storage ----------
  let store = null;
  let tempDir = null;
  const storageEntry = path.join(serverRoot, "src", "storage", "index.js");
  if (fs.existsSync(storageEntry)) {
    const { mod, error } = await tryImport(storageEntry);
    if (mod && typeof mod.createStore === "function") {
      try {
        tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-coverage-"));
        store = mod.createStore({ dataDir: tempDir, log });
        if (!store || typeof store.getPlayer !== "function" || typeof store.savePlayer !== "function") {
          throw new Error("createStore returned invalid shape");
        }
        modules.store = "storage.createStore(temp)";
      } catch (e) {
        warnings.push(`storage.createStore 失败，改用内存 store: ${errorText(e)}`);
        store = null;
      }
    } else {
      warnings.push(`storage/index.js 不可用: ${error || "missing createStore"}`);
    }
  } else {
    warnings.push("storage/index.js 尚未实现，使用内存 store");
  }
  if (!store) {
    store = makeMemoryStore();
    modules.store = "fallback:memory-store";
  }

  // ---------- 4. dispatcher ----------
  const dispatchEntry = path.join(serverRoot, "src", "systems", "dispatch.js");
  const dispatchImport = await tryImport(dispatchEntry);
  if (!dispatchImport.mod || typeof dispatchImport.mod.createDispatcher !== "function") {
    throw new Error(`systems/dispatch.js 不可用: ${dispatchImport.error || "missing createDispatcher"}`);
  }
  const { createDispatcher, defaultForFields, normalizeFields } = dispatchImport.mod;
  const makeDispatcher = () => createDispatcher({ protocol, store, config, log });
  let dispatch = makeDispatcher();
  const deps = { store, config, protocol, projectRoot: "<game-root>", log };

  // ---------- 5. registerAll（失败时逐组回退） ----------
  const registration = {
    mode: "none",
    registerAllOk: false,
    errors: [],
    groups: [],
    handlerCount: 0,
    handlersInCs: 0,
  };
  const systemsEntry = path.join(serverRoot, "src", "systems", "index.js");
  if (fs.existsSync(systemsEntry)) {
    const { mod, error } = await tryImport(systemsEntry);
    if (mod && typeof mod.registerAll === "function") {
      try {
        await mod.registerAll(dispatch, deps);
        registration.mode = "registerAll";
        registration.registerAllOk = true;
      } catch (e) {
        registration.errors.push(`registerAll: ${errorText(e)}`);
        warnings.push(`registerAll 执行失败，改用逐组注册（丢弃已部分注册的 dispatcher）: ${errorText(e)}`);
      }
    } else {
      registration.errors.push(`systems/index.js: ${error || "missing registerAll"}`);
      warnings.push(`systems/index.js 不可用: ${error || "missing registerAll"}`);
    }
  } else {
    registration.errors.push("systems/index.js not found");
    warnings.push("systems/index.js 尚未创建，逐组尝试注册");
  }

  if (registration.mode === "none") {
    // 丢弃可能被部分注册的 dispatcher，重新建一个逐组注册。
    dispatch = makeDispatcher();
    registration.mode = "groups";
    for (const name of GROUP_NAMES) {
      const groupEntry = path.join(serverRoot, "src", "systems", name, "index.js");
      if (!fs.existsSync(groupEntry)) {
        registration.groups.push({ group: name, ok: false, error: "index.js not found" });
        continue;
      }
      const { mod, error } = await tryImport(groupEntry);
      if (!mod || !mod.default || typeof mod.default.register !== "function") {
        const msg = error || "default.register missing";
        registration.groups.push({ group: name, ok: false, error: msg });
        registration.errors.push(`systems/${name}: ${msg}`);
        continue;
      }
      try {
        await mod.default.register(dispatch, deps);
        registration.groups.push({ group: name, ok: true });
      } catch (e) {
        registration.groups.push({ group: name, ok: false, error: errorText(e) });
        registration.errors.push(`systems/${name}: ${errorText(e)}`);
      }
    }
  }

  registration.handlerCount = dispatch.handlers.size;
  registration.handlersInCs = [...dispatch.handlers.keys()].filter((id) => protocol.c1tos2.has(id)).length;

  // ---------- 6. usage / group assignment ----------
  let usageRaw = {};
  try {
    usageRaw = JSON.parse(fs.readFileSync(usagePath: "integration/protocol-usage.json", "utf8"));
  } catch (e) {
    warnings.push(`usage 文件不可用: ${usagePath}: ${e.message}`);
  }
  const groupOf = new Map();
  let groupAssignment = null;
  try {
    groupAssignment = JSON.parse(fs.readFileSync(groupPath: "integration/protocol-usage/group-assignment.json", "utf8"));
    for (const [g, ids] of Object.entries(groupAssignment.groups || {})) {
      for (const id of ids || []) groupOf.set(Number(id), g);
    }
    for (const id of groupAssignment.ws_auth || []) groupOf.set(Number(id), "ws_auth");
  } catch (e) {
    warnings.push(`group-assignment 文件不可用: ${groupPath}: ${e.message}`);
  }

  // ---------- 7. 行数据 ----------
  const listed = new Map(dispatch.list().map((r) => [r.id, r]));
  const ids = [...protocol.c1tos2.keys()].sort((a, b) => a - b);
  const protocols = ids.map((id) => {
    const csFields = protocol.c1tos2.get(id) || [];
    const sFields = protocol.s1toc2.get(id);
    const hasResponseSchema = !!sFields;
    const live = listed.get(id);
    const registered = dispatch.handlers.has(id);
    const wsAuth = WS_AUTH_HANDLED.has(id);
    const status = registered ? live.status : wsAuth ? "implemented" : hasResponseSchema ? "stub" : "unhandled";
    const group = groupOf.get(id) || "unassigned";
    const notes = [];
    if (live && live.note) notes.push(live.note);
    if (!hasResponseSchema) notes.push("cs-only: s1toc2 无回包 schema，dispatch 占位忽略");
    if (wsAuth && !registered) notes.push("ws-auth: 由 ws/gateway.js 特判实现（握手/心跳/登录/建角/改名/进角），不在 systems dispatch 注册表");
    if (registered && !hasResponseSchema) notes.push("已注册但无 s1toc2 回包 schema：handler 需自行 ctx.send 或忽略");
    return {
      id,
      csFields,
      hasResponseSchema,
      status,
      path: live ? live.path : registered ? dispatch.metas.get(id)?.path || "unknown" : wsAuth ? "ws/gateway.js" : "none",
      note: notes.join("; "),
      registered,
      wsAuth,
      group,
      usageHints: summarizeUsage(usageRaw[String(id)]),
    };
  });

  // ---------- 8. 汇总 ----------
  const byStatus = {};
  const byGroup = {};
  const byGroupStatus = {};
  let withResponse = 0;
  const csOnly = [];
  for (const row of protocols) {
    byStatus[row.status] = (byStatus[row.status] || 0) + 1;
    if (!byGroup[row.group]) byGroup[row.group] = { total: 0 };
    byGroup[row.group].total++;
    if (!byGroup[row.group][row.status]) byGroup[row.group][row.status] = 0;
    byGroup[row.group][row.status]++;
    if (!byGroupStatus[row.group]) byGroupStatus[row.group] = {};
    byGroupStatus[row.group][row.status] = (byGroupStatus[row.group][row.status] || 0) + 1;
    if (row.hasResponseSchema) withResponse++;
    else csOnly.push(row.id);
  }
  const extraRegistered = [...dispatch.handlers.keys()]
    .filter((id) => !protocol.c1tos2.has(id))
    .sort((a, b) => a - b)
    .map((id) => {
      const meta = dispatch.metas.get(id) || {};
      return { id, status: meta.status || "implemented", path: meta.path || "unknown", note: meta.note || "" };
    });

  const counts = {
    totalC1tos2: protocols.length,
    totalS1toc2: protocol.s1toc2.size,
    byStatus,
    byGroup,
    byGroupStatus,
    hasResponseSchema: { yes: withResponse, no: protocols.length - withResponse, csOnly },
    registered: protocols.filter((r) => r.registered).length,
    implementedOrPartial: protocols.filter((r) => r.status === "implemented" || r.status === "partial").length,
  };

  if (tempDir) {
    try {
      fs.rmSync(tempDir, { recursive: true, force: true });
    } catch (e) {
      warnings.push(`清理临时目录失败: ${tempDir}: ${e.message}`);
    }
  }

  const result = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    projectRoot: "<game-root>",
    protocolPath: "<game-root>/_meta/xkpro.decoded.json",
    usagePath: "integration/protocol-usage.json",
    groupPath: "integration/protocol-usage/group-assignment.json",
    modules,
    registration: {
      ...registration,
      extraRegisteredNotInC1tos2: extraRegistered,
      warnings,
    },
    counts,
    protocols,
  };
  log(`[coverage-export] c1tos2=${protocols.length} s1toc2=${protocol.s1toc2.size} registered=${registration.handlerCount} status=${JSON.stringify(byStatus)}`);
  return result;
}

// 供脚本复用的字段/默认值工具（dispatch 未导出时忽略）。
export function summarizeFields(fields) {
  return fieldSummary(fields);
}

function arg(name, fallback) {
  const i = process.argv.indexOf("--" + name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith("--") ? process.argv[i + 1] : fallback;
}

async function main() {
  const out = arg("out", null);
  const strict = process.argv.includes("--strict");
  const projectRoot = arg("root", process.env.XK_ROOT || DEFAULT_PROJECT_ROOT);
  let result;
  try {
    result = await collectCoverage({
      projectRoot: "<game-root>",
      serverRoot: arg("server-root", DEFAULT_SERVER_ROOT),
      usagePath: arg("usage", DEFAULT_USAGE_PATH),
      groupPath: arg("groups", DEFAULT_GROUP_PATH),
      log: (...a) => process.stderr.write(a.join(" ") + "\n"),
    });
  } catch (e) {
    process.stderr.write(`[coverage-export] fatal: ${errorText(e)}\n`);
    process.exit(1);
  }
  const text = JSON.stringify(result, null, 2) + "\n";
  if (out) {
    fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
    fs.writeFileSync(path.resolve(out), text);
    process.stderr.write(`[coverage-export] wrote ${path.resolve(out)}\n`);
  } else {
    process.stdout.write(text);
  }
  const failed = result.registration.errors.length > 0;
  if (strict && failed) process.exit(1);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main();
}
