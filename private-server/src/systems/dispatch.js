// 统一协议派发器：业务系统只注册 handler，帧/编解码由 codec+ws 网关负责。
// 约定：
//   handler(ctx) 返回 object -> 以同一 id 回包（补齐默认字段后发送）
//   handler(ctx) 返回 null/undefined -> 不自动回包（handler 可自行 ctx.send）
//   ctx = { session, id, data, account, player, store, config, proto, now, serverNow,
//           reply(obj), send(id,obj), success(extra) }
// 未注册的 C→S id 走通用占位：有同 id 的 s1toc2 表则发一份 schema 合法的默认包（status=stub），
// 没有回包 schema 的 id 直接忽略（status=unhandled），并保证不崩溃。

function defaultScalar(type, name) {
  switch (type) {
    case "int64":
      return "0~0";
    case "string":
      if (name === "m2s3g" || name === "msg" || name === "m2s3sg") return "ok";
      return "";
    default:
      return 0;
  }
}

export function defaultForFields(fields, now = 0) {
  if (!Array.isArray(fields)) return {};
  const o = {};
  for (const f of fields) {
    if (f.type === "array") {
      o[f.name] = [];
      continue;
    }
    if (f.type === "int8" && f.name === "c2o3de") { o[f.name] = 1; continue; }
    if (f.name === "code" || f.name === "s2t3ate" || f.name === "state" || f.name === "status") {
      // code/state 类字段的“成功”取值因协议而异，占位统一给 0（多数协议 0=成功）
      o[f.name] = 0;
      continue;
    }
    if ((f.name === "t2i3me" || f.name === "o2p3en_time") && (f.type === "int32" || f.type === "uint32")) {
      o[f.name] = now ? now : 0;
      continue;
    }
    o[f.name] = defaultScalar(f.type, f.name);
  }
  return o;
}

function normalizeValue(field, value) {
  if (field.type === "array") {
    if (!Array.isArray(value)) return [];
    const sub = field.fields || [];
    return value.map((item) => normalizeFields(sub, item || {}));
  }
  if (field.type === "int64") {
    if (typeof value === "string") {
      const s = value.trim();
      if (s.includes("~")) return s;
      if (/^[+-]?\d+$/.test(s)) {
        try {
          const b = BigInt(s);
          return `${Number(b >> 32n)}~${Number(b & 0xffffffffn)}`;
        } catch {
          return "0~0";
        }
      }
    }
    if (typeof value === "bigint") {
      return `${Number(value >> 32n)}~${Number(value & 0xffffffffn)}`;
    }
    const n = Number(value || 0);
    if (!Number.isFinite(n)) return "0~0";
    const b = BigInt(Math.trunc(n));
    return `${Number(b >> 32n)}~${Number(b & 0xffffffffn)}`;
  }
  return value;
}

export function normalizeFields(fields, obj) {
  const o = {};
  for (const f of fields || []) {
    let v = obj[f.name];
    if (v === undefined || v === null) continue;
    o[f.name] = normalizeValue(f, v);
  }
  return o;
}

function mergeFields(fields, base, extra) {
  const out = { ...base };
  if (!extra) return out;
  for (const f of fields || []) {
    if (extra[f.name] !== undefined && extra[f.name] !== null) {
      out[f.name] = normalizeValue(f, extra[f.name]);
    }
  }
  // 允许 handler 附带不属于协议的键，但发送时会按 schema 过滤；这里保留用于调试
  for (const k of Object.keys(extra)) {
    if (!(k in out) && extra[k] !== undefined) out[k] = extra[k];
  }
  return out;
}

import { NOOP_HUB } from "../ws/hub.js";
import { NOOP_SCHEDULER } from "./scheduler.js";

export function createDispatcher({ protocol, store, config, hub = NOOP_HUB, scheduler = NOOP_SCHEDULER, runtimeSettings = null, log = console.log }) {
  const handlers = new Map();
  const metas = new Map();
  const stats = new Map();
  const unhandledHits = new Map();

  function register(id, fn, info = {}) {
    if (typeof id !== "number" || !Number.isInteger(id)) throw new Error(`bad protocol id ${id}`);
    if (typeof fn !== "function") throw new Error(`handler for ${id} is not a function`);
    handlers.set(id, fn);
    metas.set(id, {
      id,
      status: info.status || "implemented",
      path: info.path || "unknown",
      note: info.note || "",
    });
  }

  function statusOf(id) {
    if (metas.has(id)) return metas.get(id).status;
    if (protocol.s1toc2.has(id)) return "stub";
    return "unhandled";
  }

  function sendDefault(session, id, extra, now) {
    const fields = protocol.s1toc2.get(id);
    if (!fields) return false;
    const base = defaultForFields(fields, now);
    const payload = mergeFields(fields, base, extra || {});
    session.send(id, payload);
    return true;
  }

  async function invoke(session, id, data) {
    const fields = protocol.s1toc2.get(id);
    const now = Math.floor(Date.now() / 1000);
    const account = session?.account ?? (session?.uid && typeof store?.getAccount === "function" ? store.getAccount(session.uid) : undefined);
    const ctx = {
      session,
      id,
      data: data || {},
      account,
      player: session?.player,
      store,
      config,
      proto: protocol,
      hub,
      scheduler,
      runtimeSettings,
      now: Date.now(),
      serverNow: now,
      reply: (obj) => {
        sendDefault(session, id, obj || {}, now);
        return null;
      },
      success: (extra) => {
        sendDefault(session, id, extra || {}, now);
        return null;
      },
      send: (rid, obj) => {
        const rf = protocol.s1toc2.get(rid);
        if (!rf) return false;
        const payload = mergeFields(rf, defaultForFields(rf, now), obj || {});
        session.send(rid, payload);
        return true;
      },
    };
    const st = stats.get(id) || { id, calls: 0, errors: 0, lastAt: 0 };
    st.calls++; st.lastAt = Date.now();
    stats.set(id, st);
    const fn = handlers.get(id);
    if (!fn) {
      // 通用占位策略：同 id 有 S→C schema 则回默认成功包；否则忽略，并记录命中次数供排障
      const hit = unhandledHits.get(id) || { id, hits: 0, hasSchema: Boolean(fields), lastAt: 0 };
      hit.hits++;
      hit.lastAt = Date.now();
      unhandledHits.set(id, hit);
      if (fields) {
        try { sendDefault(session, id, {}, now); } catch (e) {
          st.errors++;
          log(`[dispatch] stub encode failed id=${id}: ${e.message}`);
        }
      }
      return;
    }
    try {
      const ret = await fn(ctx);
      if (ret && typeof ret === "object") {
        sendDefault(session, id, ret, now);
      }
    } catch (e) {
      st.errors++;
      log(`[dispatch] handler error id=${id} status=${statusOf(id)}: ${e && e.stack ? e.stack : e}`);
    }
  }

  function list() {
    const ids = new Set([...protocol.c1tos2.keys(), ...handlers.keys()]);
    return [...ids].sort((a, b) => a - b).map((id) => ({
      id,
      status: statusOf(id),
      path: metas.get(id)?.path || (protocol.s1toc2.has(id) ? "fallback/default-stub" : "none"),
      note: metas.get(id)?.note || "",
      registered: handlers.has(id),
    }));
  }

  return { register, handle: invoke, invoke, statusOf, list, handlers, metas, stats, unhandledHits, hub, scheduler, runtimeSettings };
}
