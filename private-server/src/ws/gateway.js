// 指尖像素城 WebSocket 网关。
// 负责：ws 建连 + 10006 密钥握手、10002 心跳、10000 登录/账号绑定、
//       10004 创建角色、11716 改角色名/性别、10005 进入角色 + 主动推送 10003、
//       其余 C→S 协议统一交给 dispatch.handle(session, id, data)。
// 所有异常都被捕获，单个坏帧/坏连接不会影响进程。
import { WebSocketServer } from "ws";
import * as codec from "../codec/index.js";

const ID_HEARTBEAT = 10002;
const ID_LOGIN = 10000;
// 客户端 lgctrl.ts: 10000 请求的 c2l3ient_ver = BC1CN_VER("1.3.46")，
// 但回包比较的是 BC1CN_SER_VER("93")；回错会弹出 204/205“版本维护中”。
const SERVER_PROTO_VER = "93";
const ID_ENTER_GAME = 10003;
const ID_CREATE_PLAYER = 10004;
const ID_ENTER_PLAYER = 10005;
const ID_HANDSHAKE = 10006;
const ID_RENAME = 11716;
const ID_KICK = 10001;

// 10006 的字段固定为 s2e3q=39,k2e3y=22；客户端据此 setUseParam(39,22) 切到 key=22。
// 首包本身用真实客户端的初始 key=1 编码，之后所有帧用 key（默认 22）。
const HANDSHAKE_SEQ = 39;
const HANDSHAKE_FRAME_KEY = 1;

function nowSec() {
  return Math.floor(Date.now() / 1000);
}

function toBytes(data) {
  if (data == null) return null;
  if (Array.isArray(data)) {
    try {
      return new Uint8Array(Buffer.concat(data.map((b) => Buffer.from(b))));
    } catch {
      return null;
    }
  }
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  if (typeof data === "string") return new Uint8Array(Buffer.from(data, "utf8"));
  return null;
}

// 把 number/bigint/"h~l"/数字字符串统一成客户端要求的 "h~l" 字符串。
function int64String(value) {
  if (typeof value === "string") {
    const s = value.trim();
    if (s.includes("~")) {
      const [h, l] = s.split("~");
      return `${Number(h) || 0}~${Number(l) >>> 0}`;
    }
    if (/^-?\d+$/.test(s)) {
      try {
        const b = BigInt(s);
        return `${Number(b >> 32n)}~${Number(b & 0xffffffffn)}`;
      } catch {
        return "0~0";
      }
    }
    return "0~0";
  }
  if (typeof value === "bigint") {
    return `${Number(value >> 32n)}~${Number(value & 0xffffffffn)}`;
  }
  const n = Number(value);
  if (!Number.isFinite(n)) return "0~0";
  const b = BigInt(Math.trunc(n));
  return `${Number(b >> 32n)}~${Number(b & 0xffffffffn)}`;
}

// 解析 int64：接受 number、数字字符串、以及 "h~l"（高 32 位 int32 / 低 32 位 uint32）。
function parseInt64(value) {
  try {
    if (typeof value === "bigint") return value;
    if (typeof value === "number") {
      if (!Number.isFinite(value)) return null;
      return BigInt(Math.trunc(value));
    }
    if (typeof value === "string") {
      const s = value.trim();
      if (s.includes("~")) {
        const [h, l] = s.split("~");
        const hi = BigInt(h || "0");
        const lo = BigInt(l || "0") & 0xffffffffn;
        return (hi << 32n) + lo;
      }
      if (/^-?\d+$/.test(s)) return BigInt(s);
    }
  } catch {
    return null;
  }
  return null;
}

// 秒级时间戳（兼容秒/毫秒/ISO 字符串）。
function toEpochSec(value, fallback = nowSec()) {
  let n = NaN;
  if (typeof value === "number" && Number.isFinite(value)) n = value;
  else if (typeof value === "string" && value.trim()) {
    const s = value.trim();
    if (/^\d+(\.\d+)?$/.test(s)) n = Number(s);
    else {
      const t = Date.parse(s);
      if (Number.isFinite(t)) n = t;
    }
  }
  if (!Number.isFinite(n)) return fallback;
  if (n > 1e12) n = n / 1000;
  return Math.max(0, Math.floor(n));
}

function buildHandshakePayload(useKey) {
  return { s2e3q: HANDSHAKE_SEQ, k2e3y: useKey };
}

// 按 s1toc2 字段表补齐缺省字段（系统 handler 可能只给部分字段）。
function scalarDefault(field, now) {
  const name = field.name;
  if (field.type === "array") return [];
  if (field.type === "int64") return "0~0";
  if (field.type === "string") {
    if (name === "m2s3g" || name === "msg" || name === "m2s3sg") return "ok";
    return "";
  }
  if (field.type === "int8" && name === "c2o3de") return 1;
  if (name === "code" || name === "s2t3ate" || name === "state" || name === "status") return 0;
  if ((name === "t2i3me" || name === "o2p3en_time") && (field.type === "int32" || field.type === "uint32")) return now;
  return 0;
}

function fillFields(fields, src, now) {
  const input = src && typeof src === "object" ? src : {};
  const out = {};
  for (const f of fields || []) {
    const v = input[f.name];
    if (f.type === "array") {
      const arr = Array.isArray(v) ? v : [];
      out[f.name] = arr.map((item) => fillFields(f.fields || [], item, now));
      continue;
    }
    if (v === undefined || v === null) {
      out[f.name] = scalarDefault(f, now);
      continue;
    }
    if (f.type === "int64") out[f.name] = int64String(v);
    else if (f.type === "string") out[f.name] = String(v);
    else out[f.name] = v;
  }
  return out;
}

function normalizeName(value, maxLen = 32) {
  if (typeof value !== "string") {
    if (value === undefined || value === null) return "";
    value = String(value);
  }
  const s = value.trim();
  return s.slice(0, maxLen);
}

function pickNickname(obj) {
  if (!obj || typeof obj !== "object") return "";
  for (const key of ["username", "nickname", "n2a3me", "name", "userName"]) {
    const v = obj[key];
    if (typeof v === "string" && v.trim()) return normalizeName(v);
  }
  if (obj.user && typeof obj.user === "object") {
    for (const key of ["username", "nickname", "name"]) {
      const v = obj.user[key];
      if (typeof v === "string" && v.trim()) return normalizeName(v);
    }
  }
  return "";
}

function defaultPlayerName(uid) {
  const tail = String(uid ?? "").slice(-4);
  return tail ? `旅行者${tail}` : "旅行者";
}

function playerSummary(player) {
  const created = toEpochSec(player.createdAt ?? player.regTime ?? player.r2e3g_time, nowSec());
  return {
    p2l3ayer_id: int64String(player.id),
    n2a3me: String(player.name ?? player.n2a3me ?? ""),
    s2e3x: Number(player.sex ?? player.s2e3x ?? 1),
    l2e3vel: Number(player.level ?? player.l2e3vel ?? 1),
    r2e3g_time: created,
  };
}

/**
 * 挂载 WebSocket 网关。
 * @param {object} opts
 * @param {import('node:http').Server} opts.server 已创建/待监听的 HTTP server
 * @param {{c1tos2: Map<number, any[]>, s1toc2: Map<number, any[]>}} opts.protocol
 * @param {object} opts.store 持久化存储（getOrCreateAccount/listPlayers/createPlayer/getPlayer/savePlayer...）
 * @param {object} opts.config 配置对象（网关当前不强制使用）
 * @param {object} opts.dispatch createDispatcher 结果（handle/register/...）
 * @param {Function} [opts.log]
 * @param {number} [opts.key=22]
 * @param {"local"|"token"} [opts.authMode="local"]
 * @param {Function} [opts.verifyToken]
 * @param {object} [opts.runtimeSettings]
 * @param {number} [opts.idleTimeoutMs] 心跳/空闲超时（默认 180000 或 XK_WS_IDLE_MS）
 * @param {number} [opts.sweepIntervalMs] 空闲扫描间隔（默认 15000 或 XK_WS_SWEEP_MS）
 * @returns {{wss: WebSocketServer, close: Function, stats: Function}}
 */
export function attachWebSocket({
  server,
  protocol,
  store,
  config,
  dispatch,
  hub = null,
  log,
  key = 22,
  authMode = "local",
  verifyToken = null,
  runtimeSettings = null,
  idleTimeoutMs,
  sweepIntervalMs,
} = {}) {
  const effectiveAuthMode = authMode ?? "local";
  if (effectiveAuthMode !== "local" && effectiveAuthMode !== "token") {
    throw new Error(`attachWebSocket: invalid authMode "${effectiveAuthMode}" (expected "local" or "token")`);
  }
  if (effectiveAuthMode === "token" && typeof verifyToken !== "function") {
    throw new Error("attachWebSocket: verifyToken is required when authMode is 'token'");
  }
  const logf = typeof log === "function" ? log : () => {};
  const useKey = Number.isInteger(key) && key >= 0 && key <= 255 ? key : 22;
  const c1tos2 = protocol?.c1tos2 instanceof Map ? protocol.c1tos2 : new Map();
  const s1toc2 = protocol?.s1toc2 instanceof Map ? protocol.s1toc2 : new Map();

  const envIdle = Number(process.env.XK_WS_IDLE_MS);
  const envSweep = Number(process.env.XK_WS_SWEEP_MS);
  const idleMs = Number.isFinite(idleTimeoutMs) && idleTimeoutMs > 0
    ? idleTimeoutMs
    : (Number.isFinite(envIdle) && envIdle > 0 ? envIdle : 180000);
  const sweepMs = Number.isFinite(sweepIntervalMs) && sweepIntervalMs > 0
    ? sweepIntervalMs
    : (Number.isFinite(envSweep) && envSweep > 0 ? envSweep : 15000);

  const sessions = new Set();
  const byUid = new Map();
  let nextSessionId = 1;

  const statsData = {
    connections: 0,
    totalConnections: 0,
    packetsIn: 0,
    packetsOut: 0,
    bytesIn: 0,
    bytesOut: 0,
    errors: 0,
    frameErrors: 0,
    decodeErrors: 0,
    kicks: 0,
    timeouts: 0,
    logins: 0,
    logouts: 0,
    rejected: 0,
  };

  function recordError(e, where) {
    statsData.errors++;
    try {
      logf(`[ws] ${where}: ${e && e.stack ? e.stack : e}`);
    } catch {}
  }

  function hasDispatchHandler(id) {
    try {
      return !!(dispatch && dispatch.handlers && typeof dispatch.handlers.has === "function" && dispatch.handlers.has(id));
    } catch {
      return false;
    }
  }

  function makeSession(ws, req) {
    const session = {
      sid: nextSessionId++,
      ws,
      remoteAddress: req?.socket?.remoteAddress || "",
      path: req?.url || "",
      uid: "",
      account: null,
      channel: "",
      ver: "",
      playerId: null,
      player: null,
      nickname: "",
      authenticated: false,
      connectedAt: Date.now(),
      lastSeenAt: Date.now(),
      enteredAt: 0,
      firstRoundTriggered: false,
      _suppressSends: new Set(),
      _queue: Promise.resolve(),
    };

    session.sendRaw = function sendRaw(bytes) {
      try {
        if (!session.ws || session.ws.readyState !== 1) return false;
        const data = toBytes(bytes);
        if (!data || data.byteLength === 0) return false;
        session.ws.send(data, { binary: true });
        statsData.packetsOut++;
        statsData.bytesOut += data.byteLength;
        return true;
      } catch (e) {
        recordError(e, `sendRaw sid=${session.sid}`);
        return false;
      }
    };

    session.send = function send(id, obj, frameKey = useKey) {
      try {
        if (session._suppressSends && session._suppressSends.has(id)) return false;
        const now = nowSec();
        const fields = s1toc2.get(id);
        if (!fields) {
          logf(`[ws] no s1toc2 schema for id=${id} sid=${session.sid}`);
          return false;
        }
        const filled = fillFields(fields, obj || {}, now);
        const body = codec.encodeFields(fields, filled);
        const frame = codec.buildSCFrame(id, body, frameKey);
        return session.sendRaw(frame);
      } catch (e) {
        recordError(e, `send id=${id} sid=${session.sid}`);
        return false;
      }
    };

    session.close = function close(code = 1000) {
      try {
        if (session.ws && (session.ws.readyState === 0 || session.ws.readyState === 1)) {
          session.ws.close(code);
        }
      } catch (e) {
        recordError(e, `close sid=${session.sid}`);
      }
    };

    session.kick = function kick(msg = "kicked") {
      try {
        session.send(ID_KICK, { m2s3g: String(msg), r2e3start: 0 });
      } catch {}
      statsData.kicks++;
      session.close(4001);
    };

    return session;
  }

  function sendEnterGameInfo(session) {
    const now = nowSec();
    let player = session.player;
    if (!player && session.playerId != null) {
      try { player = store?.getPlayer?.(Number(session.playerId)) || null; } catch {}
    }
    const openAt = toEpochSec(player?.openTime ?? player?.o2p3en_time, now);
    session.send(ID_ENTER_GAME, { t2i3me: now, o2p3en_time: openAt });
  }

  // 可选兼容：系统层若注册了 10003 handler，允许它做“主城首轮”副作用；
  // 10003 的回包由网关独占（用 _suppressSends 抑制 dispatch 自动回包，避免重复）。
  async function triggerFirstRound(session) {
    if (session.firstRoundTriggered) return;
    if (!hasDispatchHandler(ID_ENTER_GAME)) return;
    session.firstRoundTriggered = true;
    session._suppressSends.add(ID_ENTER_GAME);
    try {
      await dispatch.handle(session, ID_ENTER_GAME, {});
    } catch (e) {
      recordError(e, `first-round sid=${session.sid}`);
    } finally {
      session._suppressSends.delete(ID_ENTER_GAME);
    }
  }

  async function enterGamePush(session) {
    session.enteredAt = Date.now();
    sendEnterGameInfo(session);
    await triggerFirstRound(session);
    // 11101（玩家全量信息）是服务端在进入角色后应主动推送的协议：
    // 客户端 loadingctrl 把 [11101, 13300, 16010] 列为主城加载必须等待的协议
    // （NXkLoadConst.CXkNeedPros）。缺 11101 时客户端 pInfo 一直为空，加载进度会卡在 78%，
    // 并导致 22040 等依赖当前玩家信息的处理器读取 null.p2l3ayer_id。
    await pushProtocol(session, 11101);
  }

  async function pushProtocol(session, id, data = {}) {
    if (!hasDispatchHandler(id)) return;
    try {
      await dispatch.handle(session, id, data);
    } catch (e) {
      recordError(e, `push id=${id} sid=${session.sid}`);
    }
  }

  function replyLoginFailure(session, data, message) {
    const ver = String(data?.c2l3ient_ver ?? session.ver ?? "");
    session.send(ID_LOGIN, {
      c2o3de: 0,
      m2s3g: String(message || "login failed"),
      p2l3ayer_list: [],
      c2l3ient_ver: SERVER_PROTO_VER,
      a2c3count: String(data?.a2c3count ?? session.uid ?? ""),
      c2o3okie: "",
      open_time: nowSec(),
    });
  }

  async function handleLogin(session, data) {
    let uid = String(data.a2c3count ?? "").trim();
    const ver = String(data.c2l3ient_ver ?? "");
    session.ver = ver;
    session.channel = String(data.c2h3annel ?? "");
    let verifiedToken = null;
    if (effectiveAuthMode === "token") {
      const rawToken = String(data.t2o3ken ?? "").trim();
      if (!rawToken) {
        statsData.rejected++;
        replyLoginFailure(session, data, "缺少登录令牌");
        return;
      }
      let res = null;
      try {
        res = await verifyToken(rawToken);
      } catch (e) {
        recordError(e, `verifyToken sid=${session.sid}`);
        statsData.rejected++;
        replyLoginFailure(session, data, "令牌校验服务异常");
        return;
      }
      if (!res || res.ok !== true) {
        statsData.rejected++;
        replyLoginFailure(session, data, res?.reason || "登录令牌无效或已过期");
        return;
      }
      const tokenUid = String(res.uid ?? "").trim();
      if (!tokenUid) {
        statsData.rejected++;
        replyLoginFailure(session, data, "登录令牌缺少账号信息");
        return;
      }
      if (uid && tokenUid !== uid) {
        statsData.rejected++;
        replyLoginFailure(session, data, "账号与登录令牌不匹配");
        return;
      }
      uid = tokenUid;
      verifiedToken = res;
    }
    if (!uid) {
      statsData.rejected++;
      replyLoginFailure(session, data, "账号无效");
      return;
    }
    try {
      const existing = typeof store?.getAccount === "function" ? store.getAccount(uid) : null;
      if (existing && existing.banned === true) {
        statsData.rejected++;
        replyLoginFailure(session, data, "账号已被封禁");
        return;
      }
    } catch (e) {
      recordError(e, `getAccount uid=${uid}`);
      replyLoginFailure(session, data, "账号服务异常");
      return;
    }
    let j = {};
    if (data.j2s3on) {
      try { j = JSON.parse(data.j2s3on) || {}; } catch { j = {}; }
    }
    let account = null;
    try {
      account = store.getOrCreateAccount(uid, { channel: session.channel, ver, platform: String(data.p2l3atform ?? "") });
    } catch (e) {
      recordError(e, `getOrCreateAccount uid=${uid}`);
      replyLoginFailure(session, data, "账号服务异常");
      return;
    }
    if (!account) account = { uid, token: `local-token-${uid}` };
    if (account.banned === true) {
      statsData.rejected++;
      replyLoginFailure(session, data, "账号已被封禁");
      return;
    }

    // 同一连接切换账号：清理旧绑定，避免 byUid/角色残留。
    if (session.uid && session.uid !== uid) {
      if (byUid.get(session.uid) === session) byUid.delete(session.uid);
      session.playerId = null;
      session.player = null;
      session.nickname = "";
      session.firstRoundTriggered = false;
    }

    session.uid = uid;
    session.account = account;
    session.authenticated = true;
    session.channel = session.channel || String(account.channel ?? "");
    const nickFromJoin = pickNickname(j) || (verifiedToken?.username ? normalizeName(verifiedToken.username) : "");
    if (nickFromJoin && !pickNickname(account) && store.saveAccount) {
      account.username = nickFromJoin;
      try { store.saveAccount(account); } catch {}
    }
    const nick = nickFromJoin || pickNickname(account);
    if (nick) session.nickname = nick;

    // 账号绑定：byUid 指向当前会话；可选踢掉同一账号的旧连接（默认关闭，避免并行验收互相踢）。
    const old = byUid.get(uid);
    if (old && old !== session && old.ws && old.ws.readyState === 1) {
      if (process.env.XK_WS_KICK_OLD === "1") {
        try { old.kick("账号已在其他连接登录"); } catch {}
      }
    }
    byUid.set(uid, session);
    statsData.logins++;

    let players = [];
    try {
      players = store.listPlayers ? store.listPlayers(uid) : [];
      if (!Array.isArray(players)) players = [];
    } catch (e) {
      recordError(e, `listPlayers uid=${uid}`);
      players = [];
    }

    const list = players.map(playerSummary);
    const cookie = String(account.token ?? account.cookie ?? `local-token-${uid}`);
    const openTime = toEpochSec(account.createdAt ?? account.openTime, nowSec());
    session.send(ID_LOGIN, {
      c2o3de: 1,
      m2s3g: "ok",
      p2l3ayer_list: list,
      c2l3ient_ver: SERVER_PROTO_VER, // 客户端对比 BC1CN_SER_VER("93")；回声 1.3.46 会触发 205/204 版本维护
      a2c3count: uid,
      c2o3okie: cookie,
      open_time: openTime,
    });
    logf(`[ws] login sid=${session.sid} uid=${uid} channel=${session.channel} ver=${ver} players=${list.length}`);
  }

  function handleCreatePlayer(session) {
    if (!session.uid || !session.authenticated) {
      statsData.rejected++;
      session.send(ID_CREATE_PLAYER, { c2o3de: 0, m2s3g: "请先登录", p2l3ayer_id: "0~0", n2a3me: "", s2e3x: 1, l2e3vel: 0, r2e3g_time: nowSec() });
      return;
    }
    const name = session.nickname || defaultPlayerName(session.uid);
    let player = null;
    try {
      player = store.createPlayer(session.uid, { name, sex: 1 });
    } catch (e) {
      recordError(e, `createPlayer uid=${session.uid}`);
      session.send(ID_CREATE_PLAYER, { c2o3de: 0, m2s3g: "创建角色失败", p2l3ayer_id: "0~0", n2a3me: "", s2e3x: 1, l2e3vel: 0, r2e3g_time: nowSec() });
      return;
    }
    if (!player) {
      statsData.rejected++;
      session.send(ID_CREATE_PLAYER, { c2o3de: 0, m2s3g: "创建角色失败", p2l3ayer_id: "0~0", n2a3me: "", s2e3x: 1, l2e3vel: 0, r2e3g_time: nowSec() });
      return;
    }
    if (player) {
      session.playerId = player.id;
      session.nickname = String(player.name ?? name);
    }
    session.send(ID_CREATE_PLAYER, {
      c2o3de: 1,
      m2s3g: "ok",
      p2l3ayer_id: int64String(player.id),
      n2a3me: String(player.name ?? name),
      s2e3x: Number(player.sex ?? 1),
      l2e3vel: Number(player.level ?? 1),
      r2e3g_time: toEpochSec(player.createdAt, nowSec()),
    });
    logf(`[ws] createPlayer sid=${session.sid} uid=${session.uid} player=${player.id}`);
  }

  function resolveEditTarget(session) {
    if (session.playerId != null) {
      try {
        const p = store?.getPlayer?.(Number(session.playerId));
        if (p) return p;
      } catch {}
    }
    if (session.player) return session.player;
    try {
      const list = store?.listPlayers?.(session.uid) || [];
      if (Array.isArray(list) && list.length) return list[list.length - 1];
    } catch {}
    return null;
  }

  function handleRename(session, data) {
    if (!session.uid || !session.authenticated) {
      statsData.rejected++;
      session.send(ID_RENAME, { c2o3de: 0, m2s3g: "请先登录", n2a3me: "", s2e3x: 1 });
      return;
    }
    const target = resolveEditTarget(session);
    if (!target) {
      statsData.rejected++;
      session.send(ID_RENAME, { c2o3de: 0, m2s3g: "没有角色", n2a3me: "", s2e3x: 1 });
      return;
    }
    const newName = normalizeName(data.n2a3me);
    if (!newName) {
      statsData.rejected++;
      session.send(ID_RENAME, { c2o3de: 0, m2s3g: "名字不能为空", n2a3me: String(target.name ?? ""), s2e3x: Number(target.sex ?? 1) });
      return;
    }
    const sexNum = Number(data.s2e3x);
    if (Number.isInteger(sexNum) && sexNum !== 0) target.sex = sexNum;
    else if (!Number.isInteger(Number(target.sex))) target.sex = 1;
    target.name = newName;
    try {
      if (typeof store?.savePlayer === "function") store.savePlayer(target);
    } catch (e) {
      recordError(e, `savePlayer rename player=${target.id}`);
      session.send(ID_RENAME, { c2o3de: 0, m2s3g: "保存角色失败", n2a3me: String(target.name ?? ""), s2e3x: Number(target.sex ?? 1) });
      return;
    }
    session.player = target;
    session.playerId = target.id;
    session.nickname = newName;
    session.send(ID_RENAME, { c2o3de: 1, m2s3g: "ok", n2a3me: newName, s2e3x: Number(target.sex ?? 1) });
    logf(`[ws] rename sid=${session.sid} player=${target.id} name=${newName} sex=${target.sex}`);
  }

  async function handleEnterPlayer(session, data) {
    if (!session.uid || !session.authenticated) {
      statsData.rejected++;
      session.send(ID_ENTER_PLAYER, { c2o3de: 0, m2s3g: "请先登录" });
      return;
    }
    const pid = parseInt64(data.p2l3ayer_id);
    if (pid === null) {
      statsData.rejected++;
      session.send(ID_ENTER_PLAYER, { c2o3de: 0, m2s3g: "角色 ID 无效" });
      return;
    }
    let player = null;
    if (pid <= BigInt(Number.MAX_SAFE_INTEGER)) {
      try { player = store?.getPlayer?.(Number(pid)) || null; } catch (e) {
        recordError(e, `getPlayer id=${pid}`);
      }
    }
    if (!player) {
      statsData.rejected++;
      session.send(ID_ENTER_PLAYER, { c2o3de: 0, m2s3g: "角色不存在" });
      return;
    }
    // 角色归属校验：player.uid 必须等于当前登录账号。
    if (player.uid !== undefined && player.uid !== null && String(player.uid) !== String(session.uid)) {
      statsData.rejected++;
      session.send(ID_ENTER_PLAYER, { c2o3de: 0, m2s3g: "角色不属于当前账号" });
      return;
    }
    if (pid > BigInt(Number.MAX_SAFE_INTEGER) && String(player.id) !== String(pid)) {
      statsData.rejected++;
      session.send(ID_ENTER_PLAYER, { c2o3de: 0, m2s3g: "角色不存在" });
      return;
    }
    let acct = null;
    try {
      acct = store?.getAccount?.(session.uid) || null;
      if (acct) session.account = acct;
    } catch {}
    if (acct?.banned === true || session.account?.banned === true) {
      statsData.rejected++;
      session.send(ID_ENTER_PLAYER, { c2o3de: 0, m2s3g: "账号已被封禁" });
      return;
    }
    if (session.playerId != null && Number(session.playerId) !== Number(player.id)) {
      session.firstRoundTriggered = false;
    }
    player.lastLoginAt = Date.now();
    player.loginCount = Math.max(0, Number(player.loginCount) || 0) + 1;
    try { if (typeof store?.savePlayer === "function") store.savePlayer(player); } catch {}
    session.playerId = player.id;
    session.player = player;
    session.nickname = String(player.name ?? session.nickname ?? "");
    session.send(ID_ENTER_PLAYER, { c2o3de: 1, m2s3g: "ok" });
    logf(`[ws] enterPlayer sid=${session.sid} uid=${session.uid} player=${player.id}`);
    // 10003 不在 c1tos2：由网关在进入成功后主动推送。open_time 取角色开服/创建时间。
    await enterGamePush(session);
  }

  async function handleEnterGameRequest(session) {
    // 客户端正常不会发 10003；若误发则回同结构，并保证主城首轮只触发一次。
    sendEnterGameInfo(session);
    await triggerFirstRound(session);
  }

  async function handleFrame(session, raw) {
    let frame = toBytes(raw);
    if (!frame) {
      statsData.frameErrors++;
      return;
    }
    let parsed = null;
    try {
      parsed = codec.parseCSFrame(frame, useKey);
    } catch (e) {
      statsData.frameErrors++;
      recordError(e, `parseCSFrame sid=${session.sid}`);
      return;
    }
    if (!parsed || !Number.isInteger(parsed.id)) {
      statsData.frameErrors++;
      return;
    }
    const id = parsed.id;
    const payload = parsed.payload ?? parsed.codec ?? new Uint8Array(0);
    let data = {};
    try {
      const fields = c1tos2.get(id) || [];
      if (fields.length > 0) {
        data = codec.decodeFields(fields, payload || new Uint8Array(0));
      } else if (payload && payload.byteLength > 0) {
        // c1tos2 无此 id，或 payload 不该有内容：尽量解，失败按坏帧跳过。
        data = codec.decodeFields([], payload);
      }
    } catch (e) {
      statsData.decodeErrors++;
      recordError(e, `decode id=${id} sid=${session.sid}`);
      return;
    }

    switch (id) {
      case ID_HEARTBEAT:
        session.send(ID_HEARTBEAT, { t2i3me: nowSec() });
        return;
      case ID_LOGIN:
        await handleLogin(session, data);
        return;
      case ID_CREATE_PLAYER:
        handleCreatePlayer(session, data);
        return;
      case ID_RENAME:
        handleRename(session, data);
        return;
      case ID_ENTER_PLAYER:
        await handleEnterPlayer(session, data);
        return;
      case ID_ENTER_GAME:
        if (!session.authenticated) return;
        // 宽松接受误发的 C→S 10003（c1tos2 无表）。
        await handleEnterGameRequest(session);
        return;
      case ID_HANDSHAKE:
      case ID_KICK:
        // 仅 S→C 控制包，客户端误发时忽略，绝不默认回包。
        return;
      default:
        break;
    }

    if (!session.authenticated || !session.player) {
      statsData.rejected++;
      return;
    }
    if (session.account?.banned === true) {
      statsData.rejected++;
      try { session.kick("账号已被封禁"); } catch {}
      return;
    }
    if (!dispatch || typeof dispatch.handle !== "function") {
      logf(`[ws] no dispatcher, drop id=${id} sid=${session.sid}`);
      return;
    }
    try {
      await dispatch.handle(session, id, data);
    } catch (e) {
      recordError(e, `dispatch id=${id} sid=${session.sid}`);
    }
  }

  const wss = new WebSocketServer({ server, maxPayload: 1024 * 1024 });

  wss.on("error", (e) => {
    recordError(e, "wss error");
  });

  wss.on("connection", (ws, req) => {
    const session = makeSession(ws, req);
    sessions.add(session);
    if (hub && typeof hub.attach === "function") hub.attach(session);
    statsData.connections = sessions.size;
    statsData.totalConnections++;
    logf(`[ws] connect sid=${session.sid} from=${session.remoteAddress} path=${session.path}`);

    try {
      // 10006 首包必须用客户端初始 key=1；客户端读完 s2e3q/k2e3y 后切到 key=22。
      session.send(ID_HANDSHAKE, buildHandshakePayload(useKey), HANDSHAKE_FRAME_KEY);
    } catch (e) {
      recordError(e, `handshake sid=${session.sid}`);
    }

    ws.on("message", (data, isBinary) => {
      session.lastSeenAt = Date.now();
      statsData.packetsIn++;
      let bytes = null;
      try {
        bytes = toBytes(data);
        if (bytes) statsData.bytesIn += bytes.byteLength;
      } catch (e) {
        recordError(e, `toBytes sid=${session.sid}`);
      }
      if (!isBinary) {
        statsData.frameErrors++;
        return;
      }
      if (!bytes) {
        statsData.frameErrors++;
        return;
      }
      // 单会话串行处理，保证 10000→10004→10005 顺序。
      session._queue = session._queue
        .then(() => handleFrame(session, bytes))
        .catch((e) => recordError(e, `frame sid=${session.sid}`));
    });

    ws.on("pong", () => { session.lastSeenAt = Date.now(); });

    ws.on("error", (e) => {
      recordError(e, `ws error sid=${session.sid}`);
    });

    ws.on("close", (code) => {
      sessions.delete(session);
      if (hub && typeof hub.detach === "function") hub.detach(session);
      statsData.connections = sessions.size;
      statsData.logouts++;
      if (session.uid && byUid.get(session.uid) === session) byUid.delete(session.uid);
      logf(`[ws] disconnect sid=${session.sid} uid=${session.uid || "-"} code=${code}`);
    });
  });

  const sweepTimer = setInterval(() => {
    const now = Date.now();
    for (const session of [...sessions]) {
      try {
        if (!session.ws || session.ws.readyState !== 1) continue;
        if (now - session.lastSeenAt <= idleMs) continue;
        statsData.timeouts++;
        logf(`[ws] idle timeout sid=${session.sid} uid=${session.uid || "-"}`);
        if (session.authenticated) session.kick("心跳超时，请重新登录");
        else session.close(4000);
      } catch (e) {
        recordError(e, `sweep sid=${session.sid}`);
      }
    }
  }, sweepMs);
  if (typeof sweepTimer.unref === "function") sweepTimer.unref();

  function close() {
    try { clearInterval(sweepTimer); } catch {}
    for (const session of [...sessions]) {
      try { session.close(1001); } catch {}
    }
    return new Promise((resolve) => {
      try {
        wss.close(() => resolve());
      } catch {
        resolve();
      }
      const t = setTimeout(() => resolve(), 500);
      if (typeof t.unref === "function") t.unref();
    });
  }

  function stats() {
    return {
      connections: sessions.size,
      sessions: sessions.size,
      totalConnections: statsData.totalConnections,
      packetsIn: statsData.packetsIn,
      packetsOut: statsData.packetsOut,
      received: statsData.packetsIn,
      sent: statsData.packetsOut,
      bytesIn: statsData.bytesIn,
      bytesOut: statsData.bytesOut,
      errors: statsData.errors,
      frameErrors: statsData.frameErrors,
      decodeErrors: statsData.decodeErrors,
      kicks: statsData.kicks,
      timeouts: statsData.timeouts,
      logins: statsData.logins,
      logouts: statsData.logouts,
      rejected: statsData.rejected,
      accountsOnline: byUid.size,
      idleTimeoutMs: idleMs,
      authMode: effectiveAuthMode,
    };
  }

  function kickUid(rawUid, reason = "账号已删除") {
    const uid = String(rawUid ?? "").trim();
    if (!uid) return false;
    let kicked = false;
    for (const s of [...sessions]) {
      if (s && s.uid === uid && s.ws && s.ws.readyState <= 1) {
        try { s.kick(reason); } catch {}
        try { s.close(4002); } catch {}
        kicked = true;
      }
    }
    if (byUid.has(uid)) {
      byUid.delete(uid);
    }
    return kicked;
  }

  return { wss, close, stats, kickUid };
}

export default attachWebSocket;
