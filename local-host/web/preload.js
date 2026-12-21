// 指尖像素城 · 浏览器适配层
//
// 在 app/game.js、app/gamebridge.js 之前执行。职责：
//   - 建立浏览器环境：GameGlobal/window.canvas/__isWebviewMain
//   - 在 host-shim 提供的 bl/wx/SQSDK 之上补齐浏览器专有能力：
//     loadSubpackage、downloadFile/虚拟文件系统、音频、字体、触摸/鼠标/键盘桥接
//   - 系统信息改为真实视口（host-shim 默认是 1080x1920 固定值）
//   - 网络重写：把 xk-cn-reg / cdn-dhxk 等外网地址改到本机，其它外网一律快速失败
//   - 不修改原始客户端文件
(function () {
  'use strict';
  const W = window;
  // ---------- 渲染分辨率（在游戏适配层强制 window.devicePixelRatio=1 之前生效） ----------
  // 客户端 blapp-adapter 会把 WebView 主环境的 devicePixelRatio 改成 1；这里用
  // 不可下调的 getter 固定一个最小渲染倍率，同时保留浏览器真实 DPR 更高的情况。
  const renderPolicy = W.__xkRenderPolicy || {
    realDpr: Number(W.devicePixelRatio) > 0 ? Number(W.devicePixelRatio) : 1,
    minDpr: 3,
    renderDpr: Math.max(Number(W.devicePixelRatio) > 0 ? Number(W.devicePixelRatio) : 1, 3),
  };
  const realDpr = Number(renderPolicy.realDpr) > 0 ? Number(renderPolicy.realDpr) : 1;
  let effectiveDpr = Number(renderPolicy.renderDpr) > 0 ? Number(renderPolicy.renderDpr) : Math.max(realDpr, 3);
  function currentDpr() { return effectiveDpr; }
  try {
    Object.defineProperty(W, 'devicePixelRatio', {
      configurable: true,
      enumerable: true,
      get() { return effectiveDpr; },
      set(value) {
        // 只允许提高：适配层的 window.devicePixelRatio=1 不会把清晰度降回去。
        const next = Number(value);
        if (Number.isFinite(next) && next > effectiveDpr) effectiveDpr = next;
      },
    });
  } catch (e) {
    try { W.devicePixelRatio = effectiveDpr; } catch (e2) { /* 系统信息里的 pixelRatio 仍会使用 effectiveDpr */ }
  }
  function activeUid() {
    try {
      const value = W.localStorage && W.localStorage.getItem('xk_active_uid_v1');
      if (typeof value === 'string' && /^\d+$/.test(value.trim())) return value.trim();
    } catch (e) { /* ignore */ }
    return '100001';
  }
  // ---------- 浏览器日志桥（供后台 Edge 自测/排障） ----------
  try {
    let rlogCount = 0;
    const sendLog = (kind, text) => {
      try {
        if (rlogCount++ > 6000) return;
        const payload = JSON.stringify({ at: Date.now(), kind, text: String(text).slice(0, 4000) });
        if (navigator.sendBeacon) navigator.sendBeacon('/__log', payload);
        else fetch('/__log', { method: 'POST', body: payload, keepalive: true }).catch(() => {});
      } catch (e) {}
    };
    const fmt = (a) => { try { if (a instanceof Error) return a.stack || a.message; if (typeof a === 'object') return JSON.stringify(a); return String(a); } catch (e) { return String(a); } };
    for (const k of ['log', 'warn', 'error']) {
      const orig = console[k] && console[k].bind(console);
      if (orig) console[k] = (...a) => { sendLog(k, a.map(fmt).join(' ')); orig(...a); };
    }
    W.addEventListener('error', (e) => sendLog('onerror', (e.message || '') + ' @' + (e.filename || '') + ':' + (e.lineno || '')));
    W.addEventListener('unhandledrejection', (e) => sendLog('rejection', e.reason && (e.reason.stack || e.reason.message || String(e.reason))));
    W.__xkRemoteLog = sendLog;
    sendLog('render-policy', JSON.stringify({
      realDpr, renderDpr: effectiveDpr,
      iw: window.innerWidth, ih: window.innerHeight,
      target: [Math.round(window.innerWidth * effectiveDpr), Math.round(window.innerHeight * effectiveDpr)],
    }));
    setTimeout(() => sendLog('diag', 'hidden=' + document.hidden + ' vis=' + document.visibilityState + ' raf=' + (typeof requestAnimationFrame)), 1200);
    setTimeout(() => {
      try {
        const cv = document.getElementById('GameCanvas');
        const r = cv && cv.getBoundingClientRect();
        sendLog('diag2', JSON.stringify({
          iw: window.innerWidth, ih: window.innerHeight,
          dpr: window.devicePixelRatio, realDpr, renderDpr: effectiveDpr,
          sw: screen.width, sh: screen.height,
          rect: r && { x: r.x, y: r.y, w: r.width, h: r.height },
          attr: cv && { w: cv.width, h: cv.height },
          css: cv && { w: cv.style.width, h: cv.style.height },
        }));
      } catch (e) {}
    }, 2500);
    // 后台虚拟屏可能暂停 rAF：隐藏时用定时器兜底，并记录首帧供排障
    // 调试命令通道仅在显式携带 ?debugCmd=1 时开启，避免正常游玩持续轮询与远程 eval 风险
    if (/[?&]debugCmd=1(?:&|$)/.test(W.location.search || '')) {
      let lastCmd = "";
      setInterval(() => {
        fetch('/__cmd?ts=' + Date.now(), { cache: 'no-store' }).then((r) => {
          if (r.status !== 200) return null;
          return r.text();
        }).then((code) => {
          if (!code || code === lastCmd) return;
          lastCmd = code;
          try { (0, eval)(code); } catch (e) { sendLog('cmd-error', e && (e.stack || e.message)); }
        }).catch(() => {});
      }, 1200);
    }
    const nativeRAF = W.requestAnimationFrame ? W.requestAnimationFrame.bind(W) : null;
    const nativeCAF = W.cancelAnimationFrame ? W.cancelAnimationFrame.bind(W) : null;
    let rafReq = 0, rafFired = 0, timerSeq = 0;
    const timers = new Map();
    W.requestAnimationFrame = function (cb) {
      rafReq++;
      if (rafReq === 1) sendLog('diag', 'raf requested');
      const wrapped = (t) => {
        rafFired++;
        if (rafFired === 1) sendLog('diag', 'raf fired');
        try { cb(t); } catch (e) {
          sendLog('raf-cb-error', e && (e.stack || e.message));
          if (W.__xkBootError && W.__xkBootPhase !== 'running') {
            try { W.__xkBootError(e); } catch (_) {}
          }
          throw e;
        }
      };
      if (!nativeRAF || document.hidden) {
        // 负 ID 避免与浏览器原生正整数 rAF ID 冲突
        const id = -(++timerSeq);
        const to = setTimeout(() => { timers.delete(id); wrapped(performance.now()); }, 16);
        timers.set(id, to);
        return id;
      }
      return nativeRAF(wrapped);
    };
    W.cancelAnimationFrame = function (id) {
      if (timers.has(id)) { clearTimeout(timers.get(id)); timers.delete(id); return; }
      if (nativeCAF) nativeCAF(id);
    };
  } catch (e) {}
  const log = (...a) => (W.__xkLog ? W.__xkLog(...a) : console.log('[preload]', ...a));
  const warn = (...a) => (W.__xkLog ? W.__xkLog(...a) : console.warn('[preload]', ...a));

  W.GameGlobal = W;
  W.__isWebviewMain = true; // 让 blapp-adapter 走真实 DOM canvas 分支
  const canvas = document.getElementById('GameCanvas');
  if (canvas) {
    W.canvas = canvas;
    // 提高 backing store 后，CSS 尺寸必须继续等于视口；否则引擎的 3x 画布会被
    // 当成 1080 CSS 像素显示而溢出。触摸仍使用 CSS 像素，由引擎按 DPR 换算。
    try {
      canvas.style.width = '100%';
      canvas.style.height = '100%';
    } catch (e) { /* ignore */ }
  }

  // ---------- 真实视口 ----------
  function viewportInfo() {
    const w = W.innerWidth || 720;
    const h = W.innerHeight || 1280;
    const pr = currentDpr();
    return {
      screenWidth: w, screenHeight: h, windowWidth: w, windowHeight: h, pixelRatio: pr,
      statusBarHeight: 0,
      safeArea: { left: 0, top: 0, right: w, bottom: h, width: w, height: h },
      platform: 'android', _platform: 'android',
      system: 'Android 13', brand: 'Xiaomi', model: 'BrowserHost',
      SDKVersion: '4.0.0', version: '8.0.0', language: 'zh_CN',
      deviceOrientation: w > h ? 'landscape' : 'portrait',
      fontSizeSetting: 16,
    };
  }
  // 让 app/game.js 里基于 screen 宽高的方向选择与真实视口一致
  try {
    Object.defineProperty(W.screen, 'width', { configurable: true, get: () => W.innerWidth || 720 });
    Object.defineProperty(W.screen, 'height', { configurable: true, get: () => W.innerHeight || 1280 });
  } catch (e) { /* ignore */ }

  // ---------- URL 重写 ----------
  const ORIGIN = W.location.origin;
  function rewriteUrl(input) {
    if (input == null) return input;
    let s = String(input);
    if (!s || /^(data:|blob:|javascript:|about:)/i.test(s)) return s;
    // wxfile:// 虚拟文件：映射为 blob URL（图片/音频/XHR/fetch 共用），由下方 VFS 注册解析器
    if (/^wxfile:/i.test(s)) {
      try {
        const mapped = W.__xkWxFileUrl ? W.__xkWxFileUrl(s) : null;
        if (mapped) return mapped;
      } catch (e) { /* fall through */ }
      return s;
    }
    let u;
    try { u = new URL(s, W.location.href); } catch (e) { return s; }
    if (u.origin === ORIGIN) return s;
    if (u.hostname === 'cdn-dhxk.akbing.com') {
      return ORIGIN + u.pathname + u.search + u.hash;
    }
    if (u.hostname === 'xk-cn-reg.akbing.com') {
      return ORIGIN + '/api' + u.pathname + u.search + u.hash;
    }
    // 断网：未知外网请求直接打到本地 502 端点，立即失败而不是等待/泄漏
    return ORIGIN + '/__blocked?u=' + encodeURIComponent(u.href);
  }
  W.__xkRewriteUrl = rewriteUrl;

  // XMLHttpRequest
  const XHR = W.XMLHttpRequest;
  if (XHR && XHR.prototype && !XHR.prototype.__xkPatched) {
    const origOpen = XHR.prototype.open;
    XHR.prototype.open = function (method, url, async, user, password) {
      const rw = rewriteUrl(url);
      if (rw !== url) log('XHR rewrite', String(url).slice(0, 140), '->', rw.slice(0, 140));
      return origOpen.call(this, method, rw, async === undefined ? true : async, user, password);
    };
    XHR.prototype.__xkPatched = true;
  }
  // fetch
  if (W.fetch && !W.fetch.__xkPatched) {
    const origFetch = W.fetch;
    W.fetch = function (input, init) {
      try {
        if (typeof input === 'string') input = rewriteUrl(input);
        else if (input instanceof URL) input = rewriteUrl(input.href);
        else if (input && typeof input.url === 'string') {
          const rw = rewriteUrl(input.url);
          if (rw !== input.url && typeof Request === 'function') input = new Request(rw, input);
        }
      } catch (e) { /* ignore */ }
      return origFetch.call(this, input, init);
    };
    W.fetch.__xkPatched = true;
  }
  // img / audio src
  function patchSrcProp(proto) {
    if (!proto) return;
    const d = Object.getOwnPropertyDescriptor(proto, 'src');
    if (!d || !d.set) return;
    if (d.set.__xkPatched) return;
    const setter = function (v) {
      let rw = v;
      try { rw = rewriteUrl(v); } catch (e) { /* ignore */ }
      return d.set.call(this, rw);
    };
    setter.__xkPatched = true;
    try { Object.defineProperty(proto, 'src', { configurable: true, enumerable: d.enumerable, get: d.get, set: setter }); } catch (e) { /* ignore */ }
  }
  patchSrcProp(W.HTMLImageElement && W.HTMLImageElement.prototype);
  patchSrcProp(W.HTMLMediaElement && W.HTMLMediaElement.prototype);
  // WebSocket：本地 ws 服务器 / Lan 主机修正 / 外部域名 -> 本地
  const NativeWS = W.WebSocket;
  if (NativeWS && !NativeWS.__xkPatched) {
    function XkWebSocket(url, protocols) {
      let s = String(url);
      try {
        const u = new URL(s, W.location.href);
        const pageHost = W.location.hostname;
        const isLoop = (h) => h === '127.0.0.1' || h === 'localhost' || h === '::1' || h === '[::1]';
        const localHost = isLoop(pageHost);
        if (u.hostname.endsWith('akbing.com')) {
          s = 'ws://' + (localHost ? '127.0.0.1' : pageHost) + ':9001' + u.pathname;
        } else if (isLoop(u.hostname) && !localHost) {
          // 页面通过局域网 IP 访问时，把回环 WS 地址修正到页面主机
          s = u.protocol + '//' + pageHost + (u.port ? ':' + u.port : '') + u.pathname + u.search;
        } else if (u.protocol === 'ws:' || u.protocol === 'wss:') {
          // 允许同主机、回环地址以及集群 dispatch.servers 下发的其他游戏服节点
        } else {
          s = 'ws://127.0.0.1:1/__blocked';
          log('WebSocket blocked external', u.href.slice(0, 140));
        }
      } catch (e) { /* ignore */ }
      return protocols === undefined ? new NativeWS(s) : new NativeWS(s, protocols);
    }
    XkWebSocket.prototype = NativeWS.prototype;
    try { Object.setPrototypeOf(XkWebSocket, NativeWS); } catch (e) { /* ignore */ }
    ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach((k) => { try { XkWebSocket[k] = NativeWS[k]; } catch (e) {} });
    XkWebSocket.__xkPatched = true;
    W.WebSocket = XkWebSocket;
  }

  // ---------- bl / wx 基础对象（shim 缺失时的兜底） ----------
  if (!W.bl || typeof W.bl !== 'object') {
    warn('未发现 host shim 的 window.bl，创建最小兜底对象');
    W.bl = {};
  }
  const bl = W.bl;

  function safeCall(fn, ...args) { try { return fn && fn(...args); } catch (e) { warn('callback threw', e); } }
  function cbOk(opts, res) { if (!opts) return; safeCall(opts.success, res); safeCall(opts.complete, res); }
  function cbFail(opts, err) { if (!opts) return; safeCall(opts.fail, err); safeCall(opts.complete, err); }
  function ensureMethod(name, fn) {
    if (typeof bl[name] !== 'function') {
      bl[name] = fn;
    }
  }

  // SQSDK 兜底 pay：与 shim 共用 /web/pay-confirm.js 的本地确认层。
  function requestLocalPayConfirm(params, ok, fail) {
    const success = () => safeCall(ok, { code: 0, state: 0, msg: 'ok' });
    const failure = (result) => safeCall(fail, result || {
      state: 1, code: -1, msg: '用户取消购买', errMsg: 'pay:cancel', canceled: true,
    });
    const api = W.__xkPayConfirm;
    if (api && typeof api.request === 'function') {
      try {
        api.request(params, success, failure);
      } catch (e) {
        warn('pay confirm request failed', e);
        failure({ state: 1, code: -1, msg: '支付确认界面不可用', errMsg: 'pay:confirm-unavailable' });
      }
      return;
    }
    // preload 单独加载或 main 尚未暴露全局时，加载同一个共享模块。
    import('/web/pay-confirm.js').then((mod) => {
      if (mod && typeof mod.requestPayConfirm === 'function') {
        mod.requestPayConfirm(W, params, { ok: success, fail: failure }, { log: (...a) => log(...a) });
      } else {
        failure({ state: 1, code: -1, msg: '支付确认界面不可用', errMsg: 'pay:confirm-unavailable' });
      }
    }).catch((e) => {
      warn('pay-confirm module load failed', e);
      failure({ state: 1, code: -1, msg: '支付确认界面不可用', errMsg: 'pay:confirm-unavailable' });
    });
  }

  // ---------- 系统信息（覆盖为真实视口） ----------
  const origGSI = typeof bl.getSystemInfoSync === 'function' ? bl.getSystemInfoSync.bind(bl) : null;
  bl.getSystemInfoSync = function () {
    let base = {};
    if (origGSI) { try { base = origGSI() || {}; } catch (e) { /* ignore */ } }
    return Object.assign({}, base, viewportInfo());
  };
  bl.getWindowInfo = function () {
    const v = viewportInfo();
    return {
      pixelRatio: v.pixelRatio, screenWidth: v.screenWidth, screenHeight: v.screenHeight,
      windowWidth: v.windowWidth, windowHeight: v.windowHeight, statusBarHeight: 0,
      safeArea: v.safeArea, screenTop: 0, deviceOrientation: v.deviceOrientation,
    };
  };
  ensureMethod('getSystemInfo', (opts) => { const s = bl.getSystemInfoSync(); cbOk(opts, s); return s; });
  ensureMethod('getDeviceInfo', () => viewportInfo());
  ensureMethod('getAppBaseInfo', () => viewportInfo());
  ensureMethod('getBatteryInfoSync', () => ({ level: 100, isCharging: true }));
  ensureMethod('getBatteryInfo', (opts) => cbOk(opts, { level: 100, isCharging: true }));
  ensureMethod('getNetworkType', (opts) => cbOk(opts, { networkType: 'wifi', errMsg: 'getNetworkType:ok' }));
  ensureMethod('getLaunchOptionsSync', () => ({ query: {}, scene: 1001, path: '', shareTicket: '', referrerInfo: {} }));
  ensureMethod('getEnterOptionsSync', () => ({ query: {}, scene: 1001, path: '', shareTicket: '', referrerInfo: {} }));
  ensureMethod('onShow', () => {});
  ensureMethod('onHide', () => {});
  ensureMethod('offShow', () => {});
  ensureMethod('offHide', () => {});
  ensureMethod('setKeepScreenOn', (opts) => cbOk(opts, {}));
  ensureMethod('launchSuccess', () => log('bl.launchSuccess()'));
  ensureMethod('getUpdateManager', () => {
    return {
      onCheckForUpdate() {}, checkUpdate(opts) { cbOk(opts, { hasUpdate: false }); },
      onUpdateReady() {}, onUpdateFailed() {}, applyUpdate() {},
    };
  });
  ensureMethod('showModal', (opts) => { cbOk(opts, { confirm: false, cancel: true }); });
  ensureMethod('showToast', (opts) => cbOk(opts, {}));
  ensureMethod('hideToast', (opts) => cbOk(opts, {}));
  ensureMethod('showLoading', (opts) => cbOk(opts, {}));
  ensureMethod('hideLoading', (opts) => cbOk(opts, {}));
  ensureMethod('restartMiniProgram', () => { log('bl.restartMiniProgram() no-op'); });
  ensureMethod('exitMiniProgram', (opts) => { log('bl.exitMiniProgram()'); cbOk(opts, {}); });
  ensureMethod('navigateToMiniProgram', (opts) => cbOk(opts, {}));
  ensureMethod('openCustomerServiceConversation', (opts) => cbOk(opts, {}));
  ensureMethod('createGameClubButton', () => ({ show() {}, hide() {}, destroy() {}, onTap() {} }));
  ensureMethod('setClipboardData', (opts) => { try { W.navigator.clipboard && W.navigator.clipboard.writeText(opts && opts.data || ''); } catch (e) {} cbOk(opts, {}); });
  ensureMethod('getClipboardData', (opts) => cbOk(opts, { data: '' }));
  ensureMethod('reportScene', (opts) => cbOk(opts, {}));
  ensureMethod('navigateToScene', (opts) => cbOk(opts, {}));
  ensureMethod('checkScene', (opts) => cbOk(opts, { isExist: false }));
  ensureMethod('login', (opts) => {
    const uid = activeUid();
    cbOk(opts, { code: 0, errMsg: 'login:ok', data: { uid, token: 'local-token-' + uid } });
  });
  ensureMethod('checkSession', (opts) => cbOk(opts, {}));
  ensureMethod('getSetting', (opts) => cbOk(opts, { authSetting: {} }));
  ensureMethod('authorize', (opts) => cbOk(opts, {}));
  ensureMethod('request', (opts) => {
    const res = { data: { state: 0, msg: 'ok' }, statusCode: 200, header: {}, errMsg: 'request:ok' };
    cbOk(opts, res);
    return { abort() {}, onHeadersReceived() {}, offHeadersReceived() {} };
  });
  ensureMethod('shareAppMessage', (opts) => cbOk(opts, {}));
  ensureMethod('showShareMenu', (opts) => cbOk(opts, {}));
  ensureMethod('onShareAppMessage', () => {});
  ensureMethod('requestRecharge', (opts) => cbOk(opts, {}));
  ensureMethod('requestSubscribeMessage', (opts) => cbOk(opts, {}));
  ensureMethod('checkShortcut', (opts) => cbOk(opts, { status: 'none' }));
  ensureMethod('addShortcut', (opts) => cbOk(opts, {}));
  ensureMethod('createRewardedVideoAd', () => ({ load() { return Promise.resolve(); }, show() { return Promise.resolve(); }, onLoad() {}, onError() {}, onClose() {}, offLoad() {}, offError() {}, offClose() {}, destroy() {} }));
  ensureMethod('createInterstitialAd', () => ({ load() { return Promise.resolve(); }, show() { return Promise.resolve(); }, onLoad() {}, onError() {}, onClose() {}, destroy() {} }));
  ensureMethod('onMemoryWarning', () => {});
  ensureMethod('onError', () => {});
  ensureMethod('offError', () => {});
  ensureMethod('onDeviceOrientationChange', (cb) => { W.addEventListener('orientationchange', () => cb && cb({ value: W.innerWidth > W.innerHeight ? 'landscape' : 'portrait' })); });
  ensureMethod('startAccelerometer', (opts) => cbOk(opts, {}));
  ensureMethod('stopAccelerometer', (opts) => cbOk(opts, {}));
  ensureMethod('onAccelerometerChange', () => {});
  ensureMethod('offAccelerometerChange', () => {});
  ensureMethod('onNetworkStatusChange', () => {});
  ensureMethod('setPreferredFramesPerSecond', () => {});
  // ---------- 浏览器原生 EditBox 软键盘桥接 ----------
  // Cocos EditBox 仅依赖 showKeyboard/hideKeyboard/onKeyboardInput/Confirm/Complete；
  // 此前全部为空实现导致浏览器端无法聊天、发 GM 指令、改名、搜索或输入兑换码。
  const kbBridge = (() => {
    const listeners = { input: [], confirm: [], complete: [] };
    let overlay = null;
    let inputEl = null;
    let activeOpts = null;
    let completed = false;
    function emit(kind, value) {
      const list = listeners[kind].slice();
      for (const cb of list) {
        try { cb({ value: String(value == null ? '' : value) }); } catch (e) { warn('kb cb error', e); }
      }
    }
    function close(reason) {
      const el = inputEl;
      const val = el ? el.value : '';
      if (overlay && overlay.parentNode) overlay.parentNode.removeChild(overlay);
      overlay = null;
      inputEl = null;
      activeOpts = null;
      if (!completed) {
        completed = true;
        if (reason === 'confirm') emit('confirm', val);
        emit('complete', val);
      }
    }
    function show(opts) {
      close('replace');
      opts = opts || {};
      activeOpts = opts;
      completed = false;
      const wrap = document.createElement('div');
      wrap.style.cssText = 'position:fixed;inset:0;z-index:99998;display:flex;align-items:flex-end;justify-content:center;background:rgba(0,0,0,0.28);padding:12px;box-sizing:border-box;';
      const bar = document.createElement('div');
      bar.style.cssText = 'width:100%;max-width:560px;display:flex;gap:8px;align-items:center;background:#1f2430;border:1px solid #3c465d;border-radius:10px;padding:8px 10px;box-shadow:0 8px 24px rgba(0,0,0,0.45);';
      const el = document.createElement(opts.multiple ? 'textarea' : 'input');
      if (!opts.multiple) el.type = 'text';
      if (opts.maxLength > 0) el.maxLength = opts.maxLength;
      el.value = opts.defaultValue != null ? String(opts.defaultValue) : '';
      el.placeholder = opts.placeholder || '请输入内容';
      el.style.cssText = 'flex:1;min-width:0;font-size:15px;line-height:1.4;padding:8px 10px;border-radius:6px;border:1px solid #4c5772;background:#12161f;color:#fff;outline:none;' + (opts.multiple ? 'min-height:68px;resize:none;' : '');
      const okBtn = document.createElement('button');
      okBtn.type = 'button';
      okBtn.textContent = ({ done: '完成', next: '下一个', search: '搜索', go: '前往', send: '发送' }[opts.confirmType]) || '确定';
      okBtn.style.cssText = 'flex:0 0 auto;padding:8px 14px;border:none;border-radius:6px;background:#3b82f6;color:#fff;font-size:14px;font-weight:600;cursor:pointer;';
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.textContent = '取消';
      cancelBtn.style.cssText = 'flex:0 0 auto;padding:8px 10px;border:1px solid #4c5772;border-radius:6px;background:#262d3d;color:#d1d5db;font-size:14px;cursor:pointer;';
      el.addEventListener('input', () => emit('input', el.value));
      el.addEventListener('keydown', (ev) => {
        ev.stopPropagation();
        if (ev.key === 'Escape') { ev.preventDefault(); close('cancel'); }
        else if (ev.key === 'Enter' && !opts.multiple) {
          ev.preventDefault();
          const val = el.value;
          if (opts.confirmHold) emit('confirm', val);
          else close('confirm');
        }
      });
      el.addEventListener('keyup', (ev) => ev.stopPropagation());
      okBtn.addEventListener('click', () => {
        const val = el.value;
        if (opts.confirmHold) emit('confirm', val);
        else close('confirm');
      });
      cancelBtn.addEventListener('click', () => close('cancel'));
      wrap.addEventListener('click', (ev) => { if (ev.target === wrap) close('blur'); });
      bar.appendChild(el);
      bar.appendChild(okBtn);
      bar.appendChild(cancelBtn);
      wrap.appendChild(bar);
      (document.body || document.documentElement).appendChild(wrap);
      overlay = wrap;
      inputEl = el;
      setTimeout(() => { try { el.focus(); el.setSelectionRange(el.value.length, el.value.length); } catch (e) {} }, 0);
      cbOk(opts, { errMsg: 'showKeyboard:ok' });
    }
    return {
      show,
      hide(opts) { close('hide'); cbOk(opts, { errMsg: 'hideKeyboard:ok' }); },
      update(opts) { if (inputEl && opts && opts.value !== undefined) inputEl.value = String(opts.value); cbOk(opts, { errMsg: 'updateKeyboard:ok' }); },
      on(k, cb) { if (typeof cb === 'function' && !listeners[k].includes(cb)) listeners[k].push(cb); },
      off(k, cb) { if (!cb) { listeners[k].length = 0; return; } const i = listeners[k].indexOf(cb); if (i >= 0) listeners[k].splice(i, 1); },
    };
  })();
  bl.showKeyboard = kbBridge.show;
  bl.hideKeyboard = kbBridge.hide;
  bl.updateKeyboard = kbBridge.update;
  bl.onKeyboardInput = (cb) => kbBridge.on('input', cb);
  bl.onKeyboardConfirm = (cb) => kbBridge.on('confirm', cb);
  bl.onKeyboardComplete = (cb) => kbBridge.on('complete', cb);
  bl.offKeyboardInput = (cb) => kbBridge.off('input', cb);
  bl.offKeyboardConfirm = (cb) => kbBridge.off('confirm', cb);
  bl.offKeyboardComplete = (cb) => kbBridge.off('complete', cb);
  ensureMethod('getOpenDataContext', () => ({ canvas: document.createElement('canvas'), postMessage() {} }));
  ensureMethod('getSharedCanvas', () => document.createElement('canvas'));
  ensureMethod('onMessage', () => {});
  ensureMethod('triggerGC', () => {});
  ensureMethod('onAudioInterruptionBegin', () => {});
  ensureMethod('onAudioInterruptionEnd', () => {});
  ensureMethod('createCanvas', () => document.createElement('canvas'));
  ensureMethod('createImage', () => new Image());
  ensureMethod('reportAnalytics', () => {});
  ensureMethod('reportMonitor', () => {});
  // 存储兜底（shim 已有则保留）
  if (typeof bl.getStorageSync !== 'function') {
    const prefix = 'xkhost:';
    bl.setStorageSync = (k, v) => { try { W.localStorage.setItem(prefix + k, JSON.stringify(v)); } catch (e) {} };
    bl.getStorageSync = (k) => { try { const s = W.localStorage.getItem(prefix + k); return s == null ? '' : JSON.parse(s); } catch (e) { return ''; } };
    bl.removeStorageSync = (k) => { try { W.localStorage.removeItem(prefix + k); } catch (e) {} };
    bl.clearStorageSync = () => { try { Object.keys(W.localStorage).forEach((k) => { if (k.startsWith(prefix)) W.localStorage.removeItem(k); }); } catch (e) {} };
    bl.getStorageInfoSync = () => ({ keys: [], currentSize: 0, limitSize: 10240 });
    bl.setStorage = (opts) => { bl.setStorageSync(opts.key, opts.data); cbOk(opts, {}); };
    bl.getStorage = (opts) => { cbOk(opts, { data: bl.getStorageSync(opts.key) }); };
    bl.removeStorage = (opts) => { bl.removeStorageSync(opts.key); cbOk(opts, {}); };
  }
  if (!bl.env) bl.env = { USER_DATA_PATH: 'wxfile://usr' };

  // ---------- 触摸 / 鼠标 / 键盘桥接 ----------
  // Cocos 引擎在启动时会把 wx 的可枚举属性复制成自己的适配器对象；必须在 game.js 之前定义。
  function toTouch(point, id) {
    return {
      identifier: id, clientX: point.clientX, clientY: point.clientY,
      pageX: point.pageX != null ? point.pageX : point.clientX,
      pageY: point.pageY != null ? point.pageY : point.clientY,
      screenX: point.screenX != null ? point.screenX : point.clientX,
      screenY: point.screenY != null ? point.screenY : point.clientY,
      force: 1,
    };
  }
  function makeTouchListeners(target) {
    const handlers = { start: [], move: [], end: [], cancel: [] };
    let active = new Map();
    let seq = 1;
    function emit(type, changedList, allList) {
      const evt = {
        touches: allList.map((p) => toTouch(p, p.identifier)),
        changedTouches: changedList.map((p) => toTouch(p, p.identifier)),
        timeStamp: performance.now(),
      };
      for (const cb of handlers[type]) { try { cb(evt); } catch (e) { warn('touch cb error', e); } }
    }
    // 原生 touch 事件
    target.addEventListener('touchstart', (e) => {
      try { if (W.__xkRemoteLog && (W.__xkTouchLogN = (W.__xkTouchLogN || 0) + 1) < 80) { const t = e.touches[0] || e.changedTouches[0]; if (t) W.__xkRemoteLog('touch', JSON.stringify({ x: t.clientX, y: t.clientY, px: t.pageX, py: t.pageY, sx: t.screenX, sy: t.screenY })); } } catch (e2) {}
      const all = Array.from(e.touches).map((t, i) => ({ identifier: t.identifier, clientX: t.clientX, clientY: t.clientY, pageX: t.pageX, pageY: t.pageY, screenX: t.screenX, screenY: t.screenY }));
      const changed = Array.from(e.changedTouches).map((t) => ({ identifier: t.identifier, clientX: t.clientX, clientY: t.clientY, pageX: t.pageX, pageY: t.pageY, screenX: t.screenX, screenY: t.screenY }));
      active.clear(); all.forEach((p) => active.set(p.identifier, p));
      emit('start', changed, all);
      e.preventDefault();
    }, { passive: false });
    target.addEventListener('touchmove', (e) => {
      const all = Array.from(e.touches).map((t) => ({ identifier: t.identifier, clientX: t.clientX, clientY: t.clientY, pageX: t.pageX, pageY: t.pageY, screenX: t.screenX, screenY: t.screenY }));
      const changed = Array.from(e.changedTouches).map((t) => ({ identifier: t.identifier, clientX: t.clientX, clientY: t.clientY, pageX: t.pageX, pageY: t.pageY, screenX: t.screenX, screenY: t.screenY }));
      active.clear(); all.forEach((p) => active.set(p.identifier, p));
      emit('move', changed, all);
      e.preventDefault();
    }, { passive: false });
    target.addEventListener('touchend', (e) => {
      const removed = Array.from(e.changedTouches).map((t) => ({ identifier: t.identifier, clientX: t.clientX, clientY: t.clientY, pageX: t.pageX, pageY: t.pageY, screenX: t.screenX, screenY: t.screenY }));
      const all = Array.from(e.touches).map((t) => ({ identifier: t.identifier, clientX: t.clientX, clientY: t.clientY, pageX: t.pageX, pageY: t.pageY, screenX: t.screenX, screenY: t.screenY }));
      active.clear(); all.forEach((p) => active.set(p.identifier, p));
      emit('end', removed, all);
      e.preventDefault();
    }, { passive: false });
    target.addEventListener('touchcancel', (e) => {
      const removed = Array.from(e.changedTouches).map((t) => ({ identifier: t.identifier, clientX: t.clientX, clientY: t.clientY }));
      const all = Array.from(e.touches).map((t) => ({ identifier: t.identifier, clientX: t.clientX, clientY: t.clientY }));
      active.clear(); all.forEach((p) => active.set(p.identifier, p));
      emit('cancel', removed, all);
      e.preventDefault();
    }, { passive: false });
    // 鼠标（无 touch 环境下也能操作）：pointer 事件 -> touch 事件（绑定 window 防止拖出画布松开卡拖拽）
    target.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' || (typeof e.button === 'number' && e.button !== 0)) return;
      const p = { identifier: 1000 + seq++, clientX: e.clientX, clientY: e.clientY, pageX: e.pageX, pageY: e.pageY };
      active.set(p.identifier, p);
      emit('start', [p], Array.from(active.values()));
    });
    W.addEventListener('pointermove', (e) => {
      if (e.pointerType === 'touch' || !active.size) return;
      const arr = Array.from(active.values());
      arr.forEach((p) => { p.clientX = e.clientX; p.clientY = e.clientY; p.pageX = e.pageX; p.pageY = e.pageY; });
      emit('move', arr.slice(0, 1), Array.from(active.values()));
    });
    const endPointer = (e, kind) => {
      if (e.pointerType === 'touch' || !active.size) return;
      const arr = Array.from(active.values());
      active.clear();
      emit(kind, arr, []);
    };
    W.addEventListener('pointerup', (e) => endPointer(e, 'end'));
    W.addEventListener('pointercancel', (e) => endPointer(e, 'cancel'));
    // 鼠标事件（引擎在桌面环境用 wx.onMouseDown/Move/Up）
    const mouseHandlers = { down: [], move: [], up: [], wheel: [] };
    target.addEventListener('mousedown', (e) => mouseHandlers.down.forEach((cb) => cb({ x: e.clientX, y: e.clientY, button: e.button })));
    target.addEventListener('mousemove', (e) => mouseHandlers.move.forEach((cb) => cb({ x: e.clientX, y: e.clientY, button: e.button })));
    target.addEventListener('mouseup', (e) => mouseHandlers.up.forEach((cb) => cb({ x: e.clientX, y: e.clientY, button: e.button })));
    target.addEventListener('wheel', (e) => mouseHandlers.wheel.forEach((cb) => cb({ x: e.clientX, y: e.clientY, deltaX: e.deltaX, deltaY: e.deltaY, button: 0 })), { passive: true });
    // 键盘
    const keyHandlers = { down: [], up: [] };
    W.addEventListener('keydown', (e) => keyHandlers.down.forEach((cb) => cb({ code: e.code, key: e.key })));
    W.addEventListener('keyup', (e) => keyHandlers.up.forEach((cb) => cb({ code: e.code, key: e.key })));
    return { handlers, mouseHandlers, keyHandlers };
  }
  let touchBridge = null;
  function bridge() {
    if (!touchBridge) {
      const target = canvas || W;
      touchBridge = makeTouchListeners(target);
    }
    return touchBridge;
  }
  ensureMethod('onTouchStart', (cb) => bridge().handlers.start.push(cb));
  ensureMethod('onTouchMove', (cb) => bridge().handlers.move.push(cb));
  ensureMethod('onTouchEnd', (cb) => bridge().handlers.end.push(cb));
  ensureMethod('onTouchCancel', (cb) => bridge().handlers.cancel.push(cb));
  bl.onTouchStart = (cb) => bridge().handlers.start.push(cb);
  bl.onTouchMove = (cb) => bridge().handlers.move.push(cb);
  bl.onTouchEnd = (cb) => bridge().handlers.end.push(cb);
  bl.onTouchCancel = (cb) => bridge().handlers.cancel.push(cb);
  // 保证 onMouse*/onKey*/onWheel 存在（引擎仅桌面环境使用）
  bl.onMouseDown = (cb) => bridge().mouseHandlers.down.push(cb);
  bl.onMouseMove = (cb) => bridge().mouseHandlers.move.push(cb);
  bl.onMouseUp = (cb) => bridge().mouseHandlers.up.push(cb);
  bl.onWheel = (cb) => bridge().mouseHandlers.wheel.push(cb);
  bl.onKeyDown = (cb) => bridge().keyHandlers.down.push(cb);
  bl.onKeyUp = (cb) => bridge().keyHandlers.up.push(cb);
  // 窗口变化通知
  const resizeHandlers = [];
  W.addEventListener('resize', () => {
    for (const cb of resizeHandlers) { try { cb({ windowWidth: W.innerWidth, windowHeight: W.innerHeight }); } catch (e) { /* ignore */ } }
  });
  bl.onWindowResize = (cb) => resizeHandlers.push(cb);
  bl.offWindowResize = (cb) => { const i = resizeHandlers.indexOf(cb); if (i >= 0) resizeHandlers.splice(i, 1); };
  ensureMethod('onWindowResize', (cb) => resizeHandlers.push(cb));

  // ---------- loadSubpackage（本地静态包已在磁盘/require 可直接加载） ----------
  bl.loadSubpackage = function (opts) {
    const task = {
      onProgressUpdate(cb) { try { cb({ progress: 100, totalBytesWritten: 0, totalBytesExpectedToWrite: 0 }); } catch (e) {} },
      abort() {},
    };
    setTimeout(() => {
      if (!opts) return;
      safeCall(opts.success, { errMsg: 'loadSubpackage:ok' });
      safeCall(opts.complete, { errMsg: 'loadSubpackage:ok' });
    }, 0);
    log('wx.loadSubpackage -> local success', opts && opts.name);
    return task;
  };

  // ---------- 虚拟文件系统 + downloadFile ----------
  const vfs = (function makeVfs() {
    const files = new Map(); // path -> { data: ArrayBuffer | string }
    const dirs = new Set(['wxfile://usr', 'wxfile://usr/gamecaches']);
    let seq = 0;

    function toArrayBuffer(d) {
      if (d instanceof ArrayBuffer) return d;
      if (ArrayBuffer.isView(d)) return d.buffer.slice(d.byteOffset, d.byteOffset + d.byteLength);
      if (typeof d === 'string') { const e = new TextEncoder().encode(d); return e.buffer.slice(e.byteOffset, e.byteOffset + e.byteLength); }
      if (d == null) return new ArrayBuffer(0);
      return new ArrayBuffer(0);
    }
    function toText(d) {
      if (typeof d === 'string') return d;
      return new TextDecoder('utf-8').decode(toArrayBuffer(d));
    }
    // 包内文件（如 src/settings.ad377.json）不在虚拟文件系统里，回退到本地 HTTP 服务器读取
    function syncFetchPackageFile(p) {
      if (files.has(p)) return;
      const s = String(p);
      if (/^wxfile:/i.test(s) || s.endsWith('/')) throw new Error('readFile:fail no such file or directory ' + s);
      const urls = [];
      if (/^https?:/i.test(s)) urls.push(rewriteUrl(s));
      else if (s.startsWith('/')) urls.push(rewriteUrl(s));
      else {
        urls.push(ORIGIN + '/app/' + s.replace(/^\.?\//, ''));
        urls.push(ORIGIN + '/' + s.replace(/^\.?\//, ''));
      }
      for (const url of urls) {
        try {
          const xhr = new XMLHttpRequest();
          xhr.open('GET', url, false);
          // 同步 XHR 不能设置 responseType；用 x-user-defined 把原始字节映射到字符串
          try { xhr.overrideMimeType('text/plain; charset=x-user-defined'); } catch (e) { /* ignore */ }
          xhr.send(null);
          if (xhr.status === 200 && typeof xhr.responseText === 'string') {
            const text = xhr.responseText;
            const bytes = new Uint8Array(text.length);
            for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i) & 0xff;
            files.set(p, { data: bytes.buffer });
            return;
          }
        } catch (e) { /* try next */ }
      }
      throw new Error('readFile:fail no such file or directory ' + s);
    }
    const fs = {
      readFile(opts) {
        let e = files.get(opts.filePath);
        if (!e) {
          try { syncFetchPackageFile(opts.filePath); e = files.get(opts.filePath); } catch (err) { /* ignore */ }
        }
        if (!e) { cbFail(opts, { errMsg: 'readFile:fail no such file or directory ' + opts.filePath }); return; }
        if (!opts.encoding) cbOk(opts, { data: toArrayBuffer(e.data).slice(0) });
        else cbOk(opts, { data: toText(e.data) });
      },
      readFileSync(p, encoding) {
        let e = files.get(p);
        if (!e) {
          try { syncFetchPackageFile(p); e = files.get(p); } catch (err) { /* ignore */ }
        }
        if (!e) throw new Error('readFileSync:fail no such file or directory ' + p);
        return encoding ? toText(e.data) : toArrayBuffer(e.data).slice(0);
      },
      writeFile(opts) {
        files.set(opts.filePath, { data: opts.data });
        revokeBlobUrl(opts.filePath);
        cbOk(opts, {});
      },
      writeFileSync(p, data, encoding) {
        files.set(p, { data });
        revokeBlobUrl(p);
      },
      copyFile(opts) {
        const e = files.get(opts.srcPath);
        if (!e) { cbFail(opts, { errMsg: 'copyFile:fail no such file ' + opts.srcPath }); return; }
        files.set(opts.destPath, { data: e.data });
        revokeBlobUrl(opts.destPath);
        cbOk(opts, {});
      },
      unlink(opts) { files.delete(opts.filePath); revokeBlobUrl(opts.filePath); cbOk(opts, {}); },
      access(opts) {
        if (files.has(opts.path) || dirs.has(opts.path)) { cbOk(opts, {}); return; }
        try { syncFetchPackageFile(opts.path); cbOk(opts, {}); } catch (e) {
          cbFail(opts, { errMsg: 'access:fail no such file or directory ' + opts.path });
        }
      },
      readdir(opts) {
        const prefix = String(opts.dirPath).replace(/\/+$/, '') + '/';
        const set = new Set();
        for (const p of files.keys()) {
          if (p.startsWith(prefix)) { const rest = p.slice(prefix.length); const i = rest.indexOf('/'); set.add(i >= 0 ? rest.slice(0, i) : rest); }
        }
        cbOk(opts, { files: Array.from(set) });
      },
      mkdir(opts) { dirs.add(opts.dirPath); cbOk(opts, {}); },
      mkdirSync(p) { dirs.add(p); },
      rmdir(opts) {
        const prefix = String(opts.dirPath).replace(/\/+$/, '');
        for (const k of Array.from(files.keys())) if (k === prefix || k.startsWith(prefix + '/')) { files.delete(k); revokeBlobUrl(k); }
        dirs.delete(prefix);
        cbOk(opts, {});
      },
      rmdirSync(p) {
        const prefix = String(p).replace(/\/+$/, '');
        for (const k of Array.from(files.keys())) if (k === prefix || k.startsWith(prefix + '/')) { files.delete(k); revokeBlobUrl(k); }
        dirs.delete(prefix);
      },
      unzip(opts) { cbFail(opts, { errMsg: 'unzip:fail not supported by browser host' }); },
      unlinkSync(p) { files.delete(p); revokeBlobUrl(p); },
    };
    async function fetchArrayBuffer(url) {
      const rw = rewriteUrl(url);
      const res = await W.fetch(rw, { method: 'GET' });
      const ab = await res.arrayBuffer();
      return { statusCode: res.status, ab };
    }
    function downloadFile(opts) {
      const task = {
        _progress: [],
        onProgressUpdate(cb) { if (typeof cb === 'function') this._progress.push(cb); },
        abort() {},
      };
      (async () => {
        try {
          const target = opts.filePath || ('wxfile://tmp_' + (++seq) + '.bin');
          if (files.has(opts.url)) {
            files.set(target, files.get(opts.url));
            cbOk(opts, { tempFilePath: target, filePath: target, statusCode: 200, errMsg: 'downloadFile:ok' });
            return;
          }
          const { statusCode, ab } = await fetchArrayBuffer(opts.url);
          if (statusCode >= 200 && statusCode < 300) { files.set(target, { data: ab }); revokeBlobUrl(target); }
          cbOk(opts, { tempFilePath: target, filePath: target, statusCode, errMsg: 'downloadFile:ok' });
        } catch (e) {
          cbFail(opts, { errMsg: 'downloadFile:fail ' + (e && e.message ? e.message : e) });
        }
      })();
      return task;
    }
    function saveFile(opts) {
      const e = files.get(opts.tempFilePath);
      if (!e) { cbFail(opts, { errMsg: 'saveFile:fail no such file ' + opts.tempFilePath }); return; }
      const target = opts.filePath || ('wxfile://usr/' + (++seq) + '.bin');
      files.set(target, e);
      cbOk(opts, { savedFilePath: target, errMsg: 'saveFile:ok' });
    }
    // ---------- wxfile:// → blob URL（浏览器无法直接加载虚拟文件） ----------
    function mimeOf(p, ab) {
      const ext = (String(p).match(/\.([a-z0-9]+)(?:\?|$)/i) || [])[1]?.toLowerCase() || '';
      const map = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
        mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', json: 'application/json',
        txt: 'text/plain', js: 'text/javascript', ttf: 'font/ttf', woff: 'font/woff', bin: 'application/octet-stream' };
      if (map[ext]) return map[ext];
      const b = new Uint8Array(ab, 0, Math.min(4, ab.byteLength));
      if (b[0] === 0x89 && b[1] === 0x50) return 'image/png';
      if (b[0] === 0xff && b[1] === 0xd8) return 'image/jpeg';
      if (b[0] === 0x52 && b[1] === 0x49) return 'audio/wav';
      if (b[0] === 0x49 && b[1] === 0x44) return 'audio/mpeg';
      return 'application/octet-stream';
    }
    // 1x1 透明 PNG（缺失图片的占位，避免无限 404/报错）
    const PLACEHOLDER_PNG = (() => {
      const b64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';
      const bin = atob(b64); const u8 = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) u8[i] = bin.charCodeAt(i);
      return u8.buffer;
    })();
    const blobUrls = new Map();
    function revokeBlobUrl(p) {
      const old = blobUrls.get(p);
      if (old) {
        blobUrls.delete(p);
        try { URL.revokeObjectURL(old); } catch (e) {}
      }
    }
    function blobUrlFor(p) {
      if (blobUrls.has(p)) return blobUrls.get(p);
      let e = files.get(p);
      if (!e) { try { syncFetchPackageFile(p); e = files.get(p); } catch (err) { /* missing */ } }
      let ab;
      if (e) ab = toArrayBuffer(e.data).slice(0);
      else if (/\.(png|jpe?g|webp|gif)(\?|$)/i.test(p)) ab = PLACEHOLDER_PNG.slice(0);
      else if (/\.(mp3|ogg|wav|m4a)(\?|$)/i.test(p)) {
        // 空 WAV 头（44 字节静音）
        ab = new Uint8Array([0x52,0x49,0x46,0x46,0x24,0,0,0,0x57,0x41,0x56,0x45,0x66,0x6d,0x74,0x20,0x10,0,0,0,1,0,1,0,0x40,0x1f,0,0,0x80,0x3e,0,0,2,0,0x10,0,0x64,0x61,0x74,0x61,0,0,0,0]).buffer;
      } else return null;
      let type = 'application/octet-stream';
      try { type = mimeOf(p, ab); } catch (err) { /* ignore */ }
      const url = URL.createObjectURL(new Blob([ab], { type }));
      blobUrls.set(p, url);
      return url;
    }
    W.__xkWxFileUrl = blobUrlFor;
    return { fs, files, dirs, downloadFile, saveFile, toArrayBuffer, blobUrlFor };
  })();
  ensureMethod('getFileSystemManager', () => vfs.fs);
  ensureMethod('downloadFile', vfs.downloadFile);
  ensureMethod('saveFile', vfs.saveFile);

  // ---------- 音频 ----------
  bl.createInnerAudioContext = (() => {
    const el = new Audio();
    const map = new Map();
    function on(name, cb) { if (!map.has(name)) map.set(name, []); map.get(name).push(cb); }
    function off(name, cb) { const a = map.get(name); if (!a) return; const i = a.indexOf(cb); if (i >= 0) a.splice(i, 1); }
    const evNames = ['canplay', 'play', 'pause', 'stop', 'ended', 'error', 'timeupdate', 'waiting', 'seeking', 'seeked', 'progress'];
    evNames.forEach((n) => el.addEventListener(n, (e) => {
      const list = map.get(n) || [];
      for (const cb of list) { try { cb(n === 'error' ? { errMsg: 'audio error', errCode: 1 } : { currentTime: el.currentTime, duration: el.duration || 0 }); } catch (err) { /* ignore */ } }
    }));
    const ctx = {
      _el: el,
      get src() { return el.src; },
      set src(v) { el.src = rewriteUrl(v); },
      get currentTime() { return el.currentTime; },
      set currentTime(v) { try { el.currentTime = v; } catch (e) {} },
      get duration() { return isFinite(el.duration) ? el.duration : 0; },
      get paused() { return el.paused; },
      get buffered() { return 0; },
      get volume() { return el.volume; },
      set volume(v) { const n = Number(v); if (Number.isFinite(n)) el.volume = Math.max(0, Math.min(1, n)); },
      get loop() { return el.loop; },
      set loop(v) { el.loop = Boolean(v); },
      get autoplay() { return el.autoplay; },
      set autoplay(v) { el.autoplay = Boolean(v); },
      startTime: 0,
      get playbackRate() { return el.playbackRate; },
      set playbackRate(v) { const n = Number(v); if (Number.isFinite(n) && n > 0) el.playbackRate = n; },
      obeyMuteSwitch: true,
      play() { const p = el.play(); if (p && p.catch) p.catch(() => {}); },
      pause() { el.pause(); },
      stop() { try { el.pause(); el.currentTime = 0; } catch (e) {} },
      seek(t) { try { el.currentTime = t; } catch (e) {} },
      destroy() { try { el.pause(); el.removeAttribute('src'); } catch (e) {} },
    };
    evNames.forEach((n) => {
      const cap = n.charAt(0).toUpperCase() + n.slice(1);
      ctx['on' + cap] = (cb) => on(n, cb);
      ctx['off' + cap] = (cb) => off(n, cb);
    });
    ctx.onWaiting = (cb) => on('waiting', cb);
    ctx.offWaiting = (cb) => off('waiting', cb);
    // WeChat API 驼峰名：onTimeUpdate/offTimeUpdate（自动生成会得到 onTimeupdate）
    ctx.onTimeUpdate = (cb) => on('timeupdate', cb);
    ctx.offTimeUpdate = (cb) => off('timeupdate', cb);
    return ctx;
  });
  bl.createVideo = (() => {
    const el = document.createElement('video');
    return {
      _el: el, get src() { return el.src; }, set src(v) { el.src = rewriteUrl(v); },
      play() { const p = el.play(); if (p && p.catch) p.catch(() => {}); }, pause() { el.pause(); },
      stop() { try { el.pause(); } catch (e) {} }, destroy() {}, show() {}, hide() {},
      onPlay() {}, offPlay() {}, onPause() {}, offPause() {}, onEnded() {}, offEnded() {},
      onError() {}, offError() {}, onTimeUpdate() {}, offTimeUpdate() {}, onWaiting() {}, offWaiting() {},
      onLoadedMetaData() {}, offLoadedMetaData() {}, onProgress() {}, offProgress() {},
      onFullscreenChange() {}, offFullscreenChange() {}, requestFullScreen() {}, exitFullScreen() {},
    };
  });

  // ---------- 字体 ----------
  let fontSeq = 0;
  ensureMethod('loadFont', (src) => {
    const family = 'xkfont' + (++fontSeq);
    try {
      const url = rewriteUrl(src);
      if (W.FontFace) {
        const face = new FontFace(family, 'url("' + url + '")');
        face.load().then((f) => W.document.fonts.add(f)).catch((e) => warn('loadFont failed', src, e && e.message));
      }
    } catch (e) { warn('loadFont error', e); }
    return family;
  });

  // ---------- SQSDK 兜底（shim 缺失时） ----------
  if (!W.SQSDK || typeof W.SQSDK !== 'object') {
    warn('未发现 host shim 的 window.SQSDK，安装最小本地兜底');
    const makeLoginData = () => {
      const uid = activeUid();
      return { uid, token: 'local-token-' + uid, pid: '823', gid: '1023513', openid: 'open-' + uid, user: { uid } };
    };
    const impl = {
      init(opts, ok, fail) { setTimeout(() => { safeCall(ok, { code: 0, state: 0 }); }, 0); },
      login(info, ok, fail) { setTimeout(() => { safeCall(ok, makeLoginData()); }, 0); },
      getCpParams(info, cb) { setTimeout(() => { safeCall(cb, { state: 0, data: { region_id: 1 } }); }, 0); },
      setShare(info, cb) { setTimeout(() => { safeCall(cb, { state: 1, code: 0 }); }, 0); },
      share(info, cb) { setTimeout(() => { safeCall(cb, { state: 1, code: 0 }); }, 0); },
      initSubscribe(info, cb) { setTimeout(() => { safeCall(cb, { code: 0 }); }, 0); },
      showSubscribe(n, cb) { setTimeout(() => { safeCall(cb, { code: 0 }); }, 0); },
      requestSubscribeSystemMessage(info, cb) { setTimeout(() => { safeCall(cb, { code: 0, state: 0 }); }, 0); },
      checkUserSubscribe(info, cb) { setTimeout(() => { safeCall(cb, { code: 0, state: 0, data: {} }); }, 0); },
      pay(d, ok, fail) { requestLocalPayConfirm(d, ok, fail); },
      addShortcut(info, cb) { setTimeout(() => { safeCall(cb, { code: 0, state: 0 }); }, 0); },
      getGameClubData(info, cb) { setTimeout(() => { safeCall(cb, { code: 0, state: 0, data: {} }); }, 0); },
    };
    const sdk = new Proxy(impl, {
      get(target, prop) {
        if (prop in target) return target[prop];
        if (prop === 'then' || typeof prop === 'symbol') return undefined;
        return function (...args) {
          const cbs = args.filter((a) => typeof a === 'function');
          if (cbs.length) setTimeout(() => safeCall(cbs[0], { code: 0, state: 0, data: {} }), 0);
          return undefined;
        };
      },
    });
    W.SQSDK = sdk;
  }
  if (!W.SQSubscribeSDK) {
    W.SQSubscribeSDK = {
      init(info, cb) { setTimeout(() => safeCall(cb, { code: 0 }), 0); },
      showSubscribe(n, cb) { setTimeout(() => safeCall(cb, { code: 0 }), 0); },
    };
  }
  if (!W.isBilibili) W.isBilibili = true;
  if (typeof W.bclfdayin !== 'function') W.bclfdayin = (...a) => console.log('[bclfdayin]', ...a);
  if (typeof W.xknetprint !== 'function') W.xknetprint = (...a) => console.log('[xknetprint]', ...a);

  // wx 与 bl 必须是同一对象（任务约束 + app adapter 会赋值 wx=bl）
  W.wx = bl;
  W.bl = bl;
  W.__isWebviewMain = true;

  log('preload done; bl methods=' + Object.keys(bl).length + ', wx===bl=' + (W.wx === W.bl));
})();
