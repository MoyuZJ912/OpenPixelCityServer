// Local payment confirmation for SQSDK.pay.
//
// No real payment/network call is made here. The client's normal success
// callback is invoked only after the user presses "同意购买"; pressing "取消"
// invokes the fail callback with a local cancel result. The success/failure
// result shapes match the existing shim (state/code/msg/data).

export const PAY_CONFIRM_TITLE = "是否进行购买充值";
export const PAY_CANCEL_MSG = "用户取消购买";
export const PAY_CONFIRM_UNAVAILABLE_MSG = "支付确认界面不可用";

const MAX_VALUE_LENGTH = 200;
const STYLE_ID = "xkPayConfirmStyle";
const OVERLAY_ID = "xkPayConfirmOverlay";

function textValue(value) {
  if (value === null || value === undefined) return "";
  const type = typeof value;
  if (type === "string") return value.trim().slice(0, MAX_VALUE_LENGTH);
  if (type === "number") return Number.isFinite(value) ? String(value).slice(0, MAX_VALUE_LENGTH) : "";
  if (type === "boolean") return String(value);
  return "";
}

function pickValue(params, keys) {
  if (!params || typeof params !== "object") return "";
  for (const key of keys) {
    const value = textValue(params[key]);
    if (value !== "") return value;
  }
  return "";
}

/** Whitelisted, display-only fields. Never dump tokens or arbitrary params. */
export function extractPayFields(params) {
  const fields = [];
  const add = (label, keys) => {
    const value = pickValue(params, keys);
    if (value) fields.push({ label, value });
  };
  add("商品", ["dpt", "productName", "productname", "product_name", "name", "title"]);
  add("金额", ["dmoney", "money", "amount", "price"]);
  add("订单", ["doid", "orderId", "order_id", "orderid", "orderNo"]);
  add("商品ID", ["productid", "productId", "product_id"]);
  add("支付方式", ["paymentType", "payType"]);
  add("角色", ["drname", "roleName"]);
  add("区服", ["dsid", "serverId"]);
  return fields;
}

export function summarizePayFields(fields) {
  const list = Array.isArray(fields) ? fields : [];
  const text = list.map((field) => field.label + "=" + field.value).join("；");
  return text || "未提供商品/金额/订单字段";
}

export function paySuccessResult() {
  return { state: 0, code: 0, msg: "ok", data: {} };
}

export function payErrorResult(reason, errMsg = "pay:cancel", canceled = true) {
  const msg = textValue(reason) || PAY_CANCEL_MSG;
  return {
    state: 1,
    code: -1,
    msg,
    errMsg: textValue(errMsg) || "pay:cancel",
    canceled: canceled !== false,
  };
}

export function payCancelResult(reason = PAY_CANCEL_MSG) {
  return payErrorResult(reason, "pay:cancel", true);
}

function safeLog(log, ...args) {
  if (typeof log !== "function") return;
  try {
    log(...args);
  } catch {
    /* logging must never break the confirm flow */
  }
}

/**
 * Pure decision core: confirm invokes ok with the existing success structure;
 * cancel invokes fail with a local failure description. Callback exceptions are
 * contained so the modal can still clean up.
 */
export function applyPayDecision(decision, callbacks = {}, options = {}) {
  options = options && typeof options === "object" ? options : {};
  const cb = callbacks && typeof callbacks === "object" ? callbacks : {};
  const ok = typeof cb.ok === "function" ? cb.ok : cb.success;
  const fail = typeof cb.fail === "function" ? cb.fail : cb.failure;
  if (decision === "confirm") {
    const result = paySuccessResult();
    try {
      if (typeof ok === "function") ok(result);
    } catch (e) {
      safeLog(options.log, "SQSDK.pay ok 回调异常: " + (e && (e.message || e)));
    }
    safeLog(options.log, options.successMessage || "SQSDK.pay 用户同意 -> 回调成功");
    return { decision: "confirm", result };
  }
  if (decision === "cancel") {
    const result = payErrorResult(options.reason || PAY_CANCEL_MSG, options.errMsg || "pay:cancel", true);
    try {
      if (typeof fail === "function") fail(result);
    } catch (e) {
      safeLog(options.log, "SQSDK.pay fail 回调异常: " + (e && (e.message || e)));
    }
    safeLog(options.log, options.cancelMessage || "SQSDK.pay 用户取消 -> 回调失败");
    return { decision: "cancel", result };
  }
  throw new Error("unknown pay decision: " + String(decision));
}

function ensureStyles(doc) {
  if (doc.getElementById && doc.getElementById(STYLE_ID)) return;
  const style = doc.createElement("style");
  style.id = STYLE_ID;
  style.textContent = `
    #${OVERLAY_ID} {
      position: fixed; inset: 0; z-index: 11000; display: flex; align-items: center; justify-content: center;
      padding: 16px; box-sizing: border-box; background: rgba(0, 0, 0, .68);
      touch-action: manipulation; overscroll-behavior: contain;
      font: 13px/1.5 system-ui, -apple-system, "Segoe UI", sans-serif; color: #e8f5e9;
    }
    #${OVERLAY_ID} .xk-pay-card {
      width: min(92vw, 420px); max-height: calc(100vh - 32px); overflow: auto;
      background: #0b131a; border: 1px solid #2b4c3b; border-radius: 14px;
      padding: 18px 16px; box-sizing: border-box; box-shadow: 0 18px 60px rgba(0, 0, 0, .6);
    }
    #${OVERLAY_ID} h2 { margin: 0 0 6px; font-size: 18px; line-height: 1.35; color: #f1fff6; }
    #${OVERLAY_ID} .xk-pay-sub { margin: 0 0 12px; color: #a9c3b2; font-size: 12px; line-height: 1.5; }
    #${OVERLAY_ID} .xk-pay-fields { display: flex; flex-direction: column; gap: 6px; margin: 0 0 12px; }
    #${OVERLAY_ID} .xk-pay-row {
      display: flex; gap: 10px; justify-content: space-between; align-items: flex-start;
      font-size: 12px; line-height: 1.5; border-bottom: 1px dotted #1d3127; padding-bottom: 5px;
    }
    #${OVERLAY_ID} .xk-pay-k { flex: 0 0 auto; color: #7da18c; }
    #${OVERLAY_ID} .xk-pay-v { color: #e8f5e9; text-align: right; word-break: break-all; }
    #${OVERLAY_ID} .xk-pay-empty { color: #7da18c; font-size: 12px; padding: 4px 0; }
    #${OVERLAY_ID} .xk-pay-note { color: #7da18c; font-size: 10px; line-height: 1.55; margin: 8px 0 12px; }
    #${OVERLAY_ID} .xk-pay-actions { display: flex; gap: 8px; }
    #${OVERLAY_ID} button.xk-pay-btn {
      flex: 1; font: 13px system-ui, sans-serif; padding: 11px 12px; border-radius: 8px;
      border: 1px solid #2b4c3b; background: #10231a; color: #dff5e6; cursor: pointer; touch-action: manipulation;
    }
    #${OVERLAY_ID} button.xk-pay-btn.xk-pay-ok {
      background: #1f6f46; border-color: #3fa86c; color: #f1fff6; font-weight: 600;
    }
    #${OVERLAY_ID} button.xk-pay-btn:disabled { opacity: .45; cursor: default; }
    @media (max-width: 420px) {
      #${OVERLAY_ID} { padding: 12px; }
      #${OVERLAY_ID} .xk-pay-card { padding: 14px 12px; }
      #${OVERLAY_ID} h2 { font-size: 16px; }
    }
  `;
  (doc.head || doc.documentElement).appendChild(style);
}

const windowStates = new WeakMap();

function getState(win) {
  let state = windowStates.get(win);
  if (!state) {
    state = { queue: [], active: null };
    windowStates.set(win, state);
  }
  return state;
}

function scheduleShowNext(win, state) {
  if (!state.queue.length) return;
  const run = () => showNext(win, state);
  if (win && typeof win.setTimeout === "function") {
    win.setTimeout(run, 0);
    return;
  }
  if (typeof setTimeout === "function") {
    setTimeout(run, 0);
    return;
  }
  run();
}

function showNext(win, state) {
  if (state.active || state.queue.length === 0) return;
  const entry = state.queue.shift();
  const log = (message) => safeLog(entry.options && entry.options.log, message);
  state.active = entry;
  let overlay = null;
  try {
    const doc = win.document;
    ensureStyles(doc);
    overlay = doc.createElement("div");
    overlay.id = OVERLAY_ID;
    overlay.setAttribute("role", "dialog");
    overlay.setAttribute("aria-modal", "true");
    overlay.setAttribute("aria-labelledby", "xkPayConfirmTitle");

    const card = doc.createElement("div");
    card.className = "xk-pay-card";
    const title = doc.createElement("h2");
    title.id = "xkPayConfirmTitle";
    title.textContent = PAY_CONFIRM_TITLE;
    const sub = doc.createElement("p");
    sub.className = "xk-pay-sub";
    sub.textContent = "请确认本次本地模拟购买。";

    const fieldsEl = doc.createElement("div");
    fieldsEl.className = "xk-pay-fields";
    if (entry.fields.length) {
      for (const field of entry.fields) {
        const row = doc.createElement("div");
        row.className = "xk-pay-row";
        const key = doc.createElement("span");
        key.className = "xk-pay-k";
        key.textContent = field.label;
        const value = doc.createElement("span");
        value.className = "xk-pay-v";
        value.textContent = field.value;
        row.appendChild(key);
        row.appendChild(value);
        fieldsEl.appendChild(row);
      }
    } else {
      const empty = doc.createElement("div");
      empty.className = "xk-pay-empty";
      empty.textContent = "未提供商品/金额/订单字段";
      fieldsEl.appendChild(empty);
    }

    const note = doc.createElement("div");
    note.className = "xk-pay-note";
    note.textContent = "本地模拟支付，不会发起真实支付或真实结算。同意后按支付成功回调处理；取消后按支付失败回调处理。";

    const actions = doc.createElement("div");
    actions.className = "xk-pay-actions";
    const cancelBtn = doc.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "xk-pay-btn";
    cancelBtn.textContent = "取消";
    const okBtn = doc.createElement("button");
    okBtn.type = "button";
    okBtn.className = "xk-pay-btn xk-pay-ok";
    okBtn.textContent = "同意购买";

    let decided = false;
    let onWindowKey = null;
    const cleanupKeyListeners = () => {
      if (!onWindowKey) return;
      try {
        win.removeEventListener("keydown", onWindowKey, true);
        win.removeEventListener("keyup", onWindowKey, true);
      } catch { /* ignore */ }
      onWindowKey = null;
    };
    const finish = (decision) => {
      if (decided) return;
      decided = true;
      cancelBtn.disabled = true;
      okBtn.disabled = true;
      cleanupKeyListeners();
      if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
      state.active = null;
      try {
        applyPayDecision(decision, entry.callbacks, entry.options);
      } finally {
        scheduleShowNext(win, state);
      }
    };
    cancelBtn.addEventListener("click", () => finish("cancel"));
    okBtn.addEventListener("click", () => finish("confirm"));

    // Keep modal-originated input from reaching game-level window listeners.
    // Handlers are on the bubble phase so buttons/card keep working normally.
    const block = (event) => event.stopPropagation();
    for (const type of ["touchstart", "touchmove", "touchend", "touchcancel",
      "pointerdown", "pointermove", "pointerup", "mousedown", "mousemove", "mouseup", "wheel", "click"]) {
      overlay.addEventListener(type, block, false);
    }
    onWindowKey = (event) => {
      event.stopPropagation();
      if (event.type === "keydown" && event.key === "Escape") {
        event.preventDefault();
        finish("cancel");
      }
    };
    win.addEventListener("keydown", onWindowKey, true);
    win.addEventListener("keyup", onWindowKey, true);

    actions.appendChild(cancelBtn);
    actions.appendChild(okBtn);
    card.appendChild(title);
    card.appendChild(sub);
    card.appendChild(fieldsEl);
    card.appendChild(note);
    card.appendChild(actions);
    overlay.appendChild(card);
    doc.body.appendChild(overlay);
    log("SQSDK.pay 等待本地确认: " + entry.summary);
    try {
      cancelBtn.focus({ preventScroll: true });
    } catch {
      /* focus is optional */
    }
  } catch (e) {
    if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
    state.active = null;
    const reason = (e && (e.message || e)) || "unknown";
    log("SQSDK.pay 确认界面创建失败: " + reason);
    try {
      applyPayDecision("cancel", entry.callbacks, Object.assign({}, entry.options, {
        reason: PAY_CONFIRM_UNAVAILABLE_MSG,
        errMsg: "pay:confirm-unavailable",
        cancelMessage: "SQSDK.pay 确认界面创建失败 -> 回调失败",
      }));
    } finally {
      scheduleShowNext(win, state);
    }
  }
}

/**
 * Show the local confirm modal for a payment request.
 *
 * - No window/document (Node tests / direct shim usage): legacy immediate
 *   success, so non-browser flows remain safe and deterministic.
 * - Browser without a body yet: fail rather than silently pretending success.
 * - Browser with body: queue one modal at a time and resolve on button click.
 */
export function requestPayConfirm(win, params, callbacks = {}, options = {}) {
  const cb = callbacks && typeof callbacks === "object" ? callbacks : {};
  const opts = options && typeof options === "object" ? options : {};
  const fields = extractPayFields(params);
  const entry = {
    callbacks: cb,
    options: opts,
    fields,
    summary: summarizePayFields(fields),
  };
  const doc = win && win.document;
  if (!doc) {
    return applyPayDecision("confirm", entry.callbacks, Object.assign({}, entry.options, {
      successMessage: "SQSDK.pay 无 DOM 确认环境 -> 按成功处理",
    }));
  }
  if (!doc.body) {
    return applyPayDecision("cancel", entry.callbacks, Object.assign({}, entry.options, {
      reason: PAY_CONFIRM_UNAVAILABLE_MSG,
      errMsg: "pay:confirm-unavailable",
      cancelMessage: "SQSDK.pay 页面未就绪 -> 回调失败",
    }));
  }
  const state = getState(win);
  state.queue.push(entry);
  if (!state.active) showNext(win, state);
  return { shown: state.active === entry, queued: state.queue.length };
}
