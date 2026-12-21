// 启动壳入口（ES module）：
//   1. 先显示账号门：选择/新建本地账号，确认后把 UID 交给 shim；
//   2. 导入 /shim/index.js 并安装 bl/wx/SQSDK/SQSubscribeSDK；
//   3. 顺序加载浏览器适配层 preload.js / CommonJS require 加载器 / 游戏启动 boot.js。
// 页面必须通过 http://<host>:<port>/ 访问（本地 server.js），不能 file://。
//
// 身份键（localStorage）：xk_accounts_v1、xk_active_uid_v1
// ?logs=1 显示可折叠诊断面板；?clean=1 保留无头/自动化兼容（跳过账号门并隐藏日志）；
// ?renderDpr=2 可下调渲染倍率（默认 3x，真实浏览器 DPR 更高时取更高值）。
import {
  DEFAULT_UID,
  getActiveUid,
  loadProfiles,
  makeDefaultLabel,
  mergeAccounts,
  normalizeUid,
  removeProfile,
  saveProfiles,
  sanitizeServerAccounts,
  setActiveUid,
  generateUid,
  resolveSavedUid,
} from "./accounts.js";
import { resolveRenderPolicy } from "./render-policy.js";
import { requestPayConfirm } from "./pay-confirm.js";

const params = new URLSearchParams(location.search);
const logsEnabled = params.get("logs") === "1";
const cleanEnabled = params.get("clean") === "1";
const skipGate = cleanEnabled || params.get("skipgate") === "1";
const storage = window.localStorage;

const renderPolicy = resolveRenderPolicy({
  realDpr: window.devicePixelRatio,
  search: location.search,
  cssWidth: window.innerWidth,
  cssHeight: window.innerHeight,
});
window.__xkRenderPolicy = renderPolicy;
if (logsEnabled) document.body.classList.add("logs");
if (cleanEnabled) document.body.classList.add("clean");

const statusEl = document.getElementById("bootStatus");
const logEl = document.getElementById("bootLog");
const toggleEl = document.getElementById("bootToggle");
const gateEl = document.getElementById("gate");
const accountListEl = document.getElementById("accountList");
const newLabelEl = document.getElementById("newLabel");
const createAccountEl = document.getElementById("createAccount");
const gateErrorEl = document.getElementById("gateError");
const gateNoteEl = document.getElementById("gateNote");
const enterGameEl = document.getElementById("enterGame");
const refreshAccountsEl = document.getElementById("refreshAccounts");
const gateDiagEl = document.getElementById("gateDiag");

const lines = [];
let bootPhase = "gate"; // gate -> boot -> running
let gateResolve = null;
let gateOpen = false;
let gateProfiles = [];
let gateServerAccounts = [];
let gateSelectedUid = "";
let gateConfirmDeleteUid = "";
let gateDeletingUid = "";
let gateFetchSeq = 0;

function setStatus(s) {
  if (statusEl) statusEl.textContent = s;
}
function formatArg(a) {
  if (a instanceof Error) return a.stack || a.message;
  if (typeof a === "string") return a;
  try {
    return JSON.stringify(a);
  } catch {
    return String(a);
  }
}
function logLine(...args) {
  const text = args.map(formatArg).join(" ");
  lines.push(text);
  if (lines.length > 400) lines.shift();
  if (logEl) logEl.textContent = lines.join("\n");
  try {
    console.log("[boot]", text);
  } catch {
    /* ignore */
  }
}
window.__xkLog = logLine;
window.__xkStatus = setStatus;
// Shared local payment confirm dialog (also used by preload's SQSDK fallback).
window.__xkPayConfirm = {
  request(params, ok, fail) {
    return requestPayConfirm(window, params, { ok, fail }, {
      log: (...args) => logLine("pay-confirm", ...args),
    });
  },
};

function showGateError(text) {
  if (gateErrorEl) gateErrorEl.textContent = text || "";
}
function showGateNote(text) {
  if (gateNoteEl) gateNoteEl.textContent = text || "";
}
function renderDiag() {
  if (!gateDiagEl) return;
  const p = renderPolicy;
  gateDiagEl.textContent =
    "画面: CSS " + p.cssWidth + "×" + p.cssHeight +
    " · 浏览器 DPR " + p.realDpr +
    " · 渲染倍率 " + p.renderDpr + "×" +
    " → 目标 " + p.pixelWidth + "×" + p.pixelHeight +
    " · 身份键 xk_active_uid_v1";
}
function showBootError(error) {
  const text = formatArg(error);
  setStatus("启动失败: " + text.split("\n")[0]);
  logLine("BOOT FAILED", error);
  document.body.classList.add("boot-error");
  document.body.classList.remove("boot-collapsed");
  if (gateOpen) showGateError(text);
}
window.__xkShowError = showBootError;

if (toggleEl) {
  toggleEl.addEventListener("click", () => {
    // 启动失败时保持错误可见；日志模式下才允许折叠/展开。
    if (document.body.classList.contains("boot-error")) return;
    document.body.classList.toggle("boot-collapsed");
  });
}

window.addEventListener("error", (e) => {
  logLine("window.onerror:", e.message || "", e.filename || "", e.lineno || "");
  if (bootPhase === "boot") showBootError(e.error || e.message || "window.onerror");
});
window.addEventListener("unhandledrejection", (e) => {
  const reason = e.reason && (e.reason.stack || e.reason.message || String(e.reason));
  logLine("unhandledrejection:", reason);
  if (bootPhase === "boot") showBootError(e.reason || "unhandledrejection");
});

function loadClassicScript(src) {
  return new Promise((resolve, reject) => {
    const s = document.createElement("script");
    s.src = src;
    s.async = false;
    s.onload = () => resolve();
    s.onerror = () => reject(new Error("加载失败: " + src));
    document.head.appendChild(s);
  });
}

function currentGateAccounts() {
  return mergeAccounts(gateProfiles, gateServerAccounts);
}

function syncGateSelection() {
  const merged = currentGateAccounts();
  if (!gateSelectedUid || !merged.some((a) => a.uid === gateSelectedUid)) {
    gateSelectedUid = getActiveUid(storage) || (gateProfiles[0] && gateProfiles[0].uid) || (merged[0] && merged[0].uid) || "";
  }
  return merged;
}

function renderAccountList() {
  if (!accountListEl) return;
  const merged = syncGateSelection();
  accountListEl.textContent = "";
  if (!merged.length) {
    const empty = document.createElement("div");
    empty.className = "account-empty";
    empty.textContent = "还没有账号。点“新建账号”开始，进入游戏后会创建角色并走新手引导。";
    accountListEl.appendChild(empty);
  }
  for (const account of merged) {
    const item = document.createElement("label");
    item.className = "account-item" + (account.uid === gateSelectedUid ? " selected" : "");
    const radio = document.createElement("input");
    radio.type = "radio";
    radio.name = "xk-gate-uid";
    radio.value = account.uid;
    radio.checked = account.uid === gateSelectedUid;
    radio.addEventListener("change", () => {
      if (!radio.checked) return;
      gateSelectedUid = account.uid;
      syncGateSelection();
      renderAccountList();
    });

    const main = document.createElement("span");
    main.className = "account-main";
    const label = document.createElement("span");
    label.className = "account-label";
    label.textContent = account.label;
    const meta = document.createElement("span");
    meta.className = "account-meta";
    const tags = [];
    if (account.local) tags.push("本地档案");
    if (account.server) tags.push("服务器已有");
    if (account.players.length) tags.push(account.players.length + " 个角色存档");
    meta.textContent = "UID " + account.uid + (tags.length ? " · " + tags.join(" · ") : "");
    const players = document.createElement("span");
    players.className = "account-players";
    if (account.players.length) {
      players.textContent = "存档: " + account.players.map((p) => {
        const name = p.name || "未命名";
        const level = p.level ? " Lv." + p.level : "";
        return name + " (" + p.id + level + ")";
      }).join("、");
    } else {
      players.textContent = account.local && !account.server ? "新账号：进入后创建角色并走新手引导" : "暂无角色：进入后创建角色";
    }
    main.appendChild(label);
    main.appendChild(meta);
    main.appendChild(players);
    item.appendChild(radio);
    item.appendChild(main);

    const ops = document.createElement("span");
    ops.className = "account-ops";
    ops.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    if (gateConfirmDeleteUid === account.uid) {
      const confirmBtn = document.createElement("button");
      confirmBtn.type = "button";
      confirmBtn.className = "account-del-confirm";
      confirmBtn.disabled = gateDeletingUid === account.uid;
      confirmBtn.textContent = gateDeletingUid === account.uid ? "删除中…" : "确认删除";
      confirmBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        deleteGateAccount(account);
      });
      const cancelBtn = document.createElement("button");
      cancelBtn.type = "button";
      cancelBtn.className = "account-del-cancel";
      cancelBtn.disabled = gateDeletingUid === account.uid;
      cancelBtn.textContent = "取消";
      cancelBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        gateConfirmDeleteUid = "";
        renderAccountList();
      });
      ops.appendChild(confirmBtn);
      ops.appendChild(cancelBtn);
    } else {
      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "account-del";
      delBtn.disabled = Boolean(gateDeletingUid);
      delBtn.textContent = "删除";
      delBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        showGateError("");
        gateConfirmDeleteUid = account.uid;
        renderAccountList();
      });
      ops.appendChild(delBtn);
    }
    item.appendChild(ops);
    accountListEl.appendChild(item);
  }
  if (enterGameEl) enterGameEl.disabled = !normalizeUid(gateSelectedUid);
  renderDiag();
}

function refreshGateAccounts() {
  const seq = ++gateFetchSeq;
  fetch("/__accounts", { cache: "no-store" })
    .then((res) => {
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res.json();
    })
    .then((payload) => {
      if (seq !== gateFetchSeq) return;
      if (payload && payload.ok === false) throw new Error(payload.error || "账号列表不可用");
      gateServerAccounts = sanitizeServerAccounts(payload);
      showGateNote("");
      renderAccountList();
    })
    .catch((e) => {
      if (seq !== gateFetchSeq) return;
      showGateNote("服务器账号列表不可用（本地账号仍可使用）：" + (e && (e.message || e)));
      renderAccountList();
    });
}

function materializeProfile(uid, accounts) {
  if (gateProfiles.some((p) => p.uid === uid)) return;
  const entry = accounts.find((a) => a.uid === uid);
  const label = (entry && entry.label) || makeDefaultLabel(uid);
  gateProfiles = saveProfiles(storage, gateProfiles.concat([{
    uid,
    label,
    createdAt: new Date().toISOString(),
  }]));
}

function enterSelectedAccount() {
  const uid = normalizeUid(gateSelectedUid);
  if (!uid) {
    showGateError("请先选择一个账号，或点“新建账号”。");
    return;
  }
  const accounts = currentGateAccounts();
  if (!accounts.some((a) => a.uid === uid)) {
    showGateError("所选账号不在列表中，请刷新列表后重试。");
    return;
  }
  materializeProfile(uid, accounts);
  setActiveUid(storage, uid);
  gateOpen = false;
  if (gateEl) gateEl.hidden = true;
  logLine("账户门: 进入账号 UID=" + uid);
  const resolve = gateResolve;
  gateResolve = null;
  if (resolve) resolve(uid);
}

async function syncAccountUsername(uid, username) {
  const cleanUid = normalizeUid(uid);
  const cleanName = typeof username === "string" ? username.trim().slice(0, 32) : "";
  if (!cleanUid || !cleanName) return false;
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => { try { ctrl.abort(); } catch {} }, 2500) : null;
  try {
    const res = await fetch("/api/accounts", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ uid: cleanUid, username: cleanName }),
      signal: ctrl ? ctrl.signal : undefined,
    });
    if (!res.ok) {
      logLine("账户门: 同步用户名失败 HTTP " + res.status + " UID=" + cleanUid);
      return false;
    }
    logLine("账户门: 已同步用户名 UID=" + cleanUid + " -> " + cleanName);
    return true;
  } catch (e) {
    logLine("账户门: 同步用户名异常 UID=" + cleanUid + ": " + (e && (e.message || e)));
    return false;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function deleteGateAccount(account) {
  const uid = normalizeUid(account && account.uid);
  if (!uid || gateDeletingUid) return;
  gateDeletingUid = uid;
  showGateError("");
  renderAccountList();
  try {
    // 总是尝试通知后端删除，防止刚新建尚未刷新的账号在刷新后复活
    if (account.server || gateServerAccounts.some((a) => normalizeUid(a && a.uid) === uid) || true) {
      const res = await fetch("/__accounts/" + encodeURIComponent(uid), { method: "DELETE" });
      if (!res.ok && res.status !== 404) {
        if (account.server) {
          let detail = "HTTP " + res.status;
          try {
            const j = await res.json();
            if (j && j.error) detail = j.error;
          } catch {}
          throw new Error(detail);
        }
      }
    }
    gateFetchSeq += 1;
    gateProfiles = saveProfiles(storage, removeProfile(gateProfiles, uid));
    gateServerAccounts = gateServerAccounts.filter((a) => normalizeUid(a && a.uid) !== uid);
    if (getActiveUid(storage) === uid) setActiveUid(storage, null);
    if (gateSelectedUid === uid) gateSelectedUid = "";
    gateConfirmDeleteUid = "";
    logLine("账户门: 已删除账号 UID=" + uid + (account.server ? "（含服务器存档）" : "（仅本地）"));
  } catch (e) {
    showGateError("删除账号失败: " + (e && (e.message || e)));
    logLine("账户门: 删除账号失败 UID=" + uid + ": " + (e && (e.message || e)));
  } finally {
    gateDeletingUid = "";
    renderAccountList();
  }
}

function createLocalAccount() {
  const label = newLabelEl ? newLabelEl.value.trim() : "";
  const existing = [];
  for (const p of gateProfiles) existing.push(p.uid);
  for (const a of gateServerAccounts) existing.push(a.uid);
  const uid = generateUid({ existingUids: existing });
  const profile = { uid, label: label || makeDefaultLabel(uid), createdAt: new Date().toISOString() };
  gateProfiles = saveProfiles(storage, gateProfiles.concat([profile]));
  gateSelectedUid = uid;
  gateConfirmDeleteUid = "";
  if (newLabelEl) newLabelEl.value = "";
  showGateError("");
  logLine("账户门: 新建本地账号 UID=" + uid + " (" + profile.label + ")");
  renderAccountList();
  syncAccountUsername(uid, profile.label);
}

function openGate() {
  return new Promise((resolve) => {
    if (!gateEl || !accountListEl) {
      logLine("账户门 DOM 不可用，使用默认/已选账号");
      resolve(resolveSavedUid(storage, loadProfiles(storage)));
      return;
    }
    gateProfiles = loadProfiles(storage);
    gateServerAccounts = [];
    gateSelectedUid = getActiveUid(storage) || (gateProfiles[0] && gateProfiles[0].uid) || "";
    gateOpen = true;
    gateResolve = resolve;
    gateEl.hidden = false;
    bootPhase = "gate";
    setStatus("启动壳: 选择账号…");
    logLine("账户门: 本地档案 " + gateProfiles.length + " 个；浏览器 DPR " +
      renderPolicy.realDpr + "，渲染倍率 " + renderPolicy.renderDpr + "×");
    renderAccountList();
    refreshGateAccounts();
  });
}

if (enterGameEl) enterGameEl.addEventListener("click", enterSelectedAccount);
if (createAccountEl) createAccountEl.addEventListener("click", createLocalAccount);
if (newLabelEl) {
  newLabelEl.addEventListener("keydown", (e) => {
    if (e.key === "Enter") {
      e.preventDefault();
      createLocalAccount();
    }
  });
}
if (refreshAccountsEl) {
  refreshAccountsEl.addEventListener("click", () => {
    showGateError("");
    refreshGateAccounts();
  });
}

async function startGame(uid) {
  const selectedUid = normalizeUid(uid) || DEFAULT_UID;
  window.__xkActiveUid = selectedUid;
  bootPhase = "boot";
  setStatus("启动壳: 使用账号 " + selectedUid + "，同步角色名并安装宿主 shim…");
  logLine("启动: UID=" + selectedUid + "，渲染倍率 " + renderPolicy.renderDpr + "×");
  const localProfile = gateProfiles.find((p) => p.uid === selectedUid) || loadProfiles(storage).find((p) => p.uid === selectedUid);
  const serverEntry = gateServerAccounts.find((a) => a.uid === selectedUid);
  const hasServerPlayers = Boolean(serverEntry && Array.isArray(serverEntry.players) && serverEntry.players.length > 0);
  if (localProfile && localProfile.label && !hasServerPlayers) {
    await syncAccountUsername(selectedUid, localProfile.label);
  }
  try {
    let shimModule = null;
    try {
      shimModule = await import("/shim/index.js");
    } catch (e) {
      logLine("未加载到 /shim/index.js，将使用 web/preload.js 的最小兜底: " + (e && e.message));
    }
    if (shimModule && typeof shimModule.installShim === "function") {
      try {
        window.__SQHostShim = shimModule.installShim({
          window,
          globalThis: window,
          localStorage: window.localStorage,
          location: window.location,
          uid: selectedUid,
          log: (...a) => logLine("shim", ...a),
        });
        logLine("host shim installed (SQSDK/bl/wx local-only, uid=" + selectedUid + ")");
      } catch (e) {
        logLine("installShim 失败: " + (e && (e.stack || e.message)));
      }
    }

    setStatus("启动壳: 加载浏览器适配层…");
    await loadClassicScript("/web/preload.js");
    setStatus("启动壳: 安装 CommonJS require…");
    await loadClassicScript("/web/require.js");
    if (params.get("skipgame") === "1") {
      bootPhase = "running";
      setStatus("启动壳: skipgame=1，已停止在游戏启动前");
      logLine("skipgame=1: preload + require installed, game.js not executed");
      return;
    }

    // 无头 Chromium / Android WebView 在页面刚加载时 GPU 进程可能尚未就绪，
    // 过早的 canvas.getContext('webgl') 会返回 null。等 WebGL 可用后再启动游戏。
    setStatus("启动壳: 等待 WebGL 就绪…");
    const webglWait = await waitForWebGL(15000);
    logLine(webglWait.ready
      ? "WebGL ready after " + webglWait.ms + "ms (" + (webglWait.renderer || "ok") + ")"
      : "WebGL NOT ready after " + webglWait.ms + "ms: " + (webglWait.error || "unknown"));
    if (!webglWait.ready) {
      throw new Error("WebGL 未就绪: " + (webglWait.error || "unknown"));
    }
    setStatus("启动壳: 启动游戏…");
    await loadClassicScript("/web/boot.js");
    bootPhase = "running";
    logLine("启动壳: game.js 入口已执行");
  } catch (e) {
    bootPhase = "running";
    setStatus("启动壳失败: " + (e && (e.message || e)));
    showBootError(e);
    try {
      console.error(e);
    } catch {
      /* ignore */
    }
  }
}

(async () => {
  logLine("画面策略: CSS " + renderPolicy.cssWidth + "×" + renderPolicy.cssHeight +
    "，浏览器 DPR " + renderPolicy.realDpr +
    "，渲染倍率 " + renderPolicy.renderDpr + "× → 目标 " +
    renderPolicy.pixelWidth + "×" + renderPolicy.pixelHeight);
  if (skipGate) {
    const uid = resolveSavedUid(storage, loadProfiles(storage));
    setActiveUid(storage, uid);
    logLine("兼容模式: 跳过账号门（clean/skipgate），使用 UID=" + uid);
    await startGame(uid);
    return;
  }
  const uid = await openGate();
  await startGame(uid);
})().catch((e) => {
  showBootError(e);
});

async function waitForWebGL(timeoutMs) {
  const start = performance.now();
  let lastError = "";
  for (;;) {
    try {
      // 直接在真正的 #GameCanvas 上创建并保留上下文：
      //   first-screen.js 与 Cocos 引擎都对同一个 canvas 调 getContext('webgl')；
      //   如果只在临时 canvas 上探测并 loseContext，主 canvas 可能仍拿不到上下文
      //   （SwiftShader 下偶发 java.lang.NullPointer 同源问题）。
      const c = document.getElementById("GameCanvas") || document.createElement("canvas");
      const opts = { alpha: false, antialias: true, depth: true, stencil: true, premultipliedAlpha: false,
        preserveDrawingBuffer: false, powerPreference: "default", failIfMajorPerformanceCaveat: false };
      const gl = c.getContext("webgl", opts) || c.getContext("webgl") || c.getContext("experimental-webgl");
      if (gl && !gl.isContextLost()) {
        window.__xkBootGL = gl;
        let renderer = "";
        try {
          const ext = gl.getExtension("WEBGL_debug_renderer_info");
          renderer = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : "";
        } catch (e) { /* ignore */ }
        return { ready: true, ms: Math.round(performance.now() - start), renderer };
      }
      lastError = "getContext returned " + gl;
    } catch (e) {
      lastError = e && e.message;
    }
    if (performance.now() - start > timeoutMs) {
      return { ready: false, ms: Math.round(performance.now() - start), error: lastError };
    }
    await new Promise((r) => setTimeout(r, 100));
  }
}
