/**
 * 指尖像素城 · 本地宿主 shim（方案 A）
 *
 * 目标：完全替换 B站小游戏宿主 API（bl / wx）与 37 SDK（window.SQSDK），
 * 让 XkBilibiliPf 走本地账号登录；37 / 上报 / 弹窗请求只记录、本地成功。
 * SQSDK.pay 只弹 local-host 的本地确认层（不接真实支付）：同意回调成功，
 * 取消回调失败；绝不发起任何真实网络请求。
 *
 * 设计约束（见 integration/verify-dsh/CONTRACTS.md §5）：
 *  - bl.getSystemInfoSync / getWindowInfo / getLaunchOptionsSync 的启动字段必须齐全；
 *  - SQSDK.login 的回调数据必须含 uid / token / pid / gid / openid / user.uid；
 *  - SQSDK.getCpParams 回调必须为 {state:0, data:{region_id:...}}；
 *  - SQSubscribeSDK.init / showSubscribe 回调 code === 0；
 *  - 不触碰 gamebridge.js 包裹过的 JSON.parse；
 *  - bl.request 绝不调用 fetch / XMLHttpRequest，所有 URL 记入 __requests。
 *
 * 浏览器可直接以 ES module 方式加载：
 *   import { installShim } from './shim/index.js';
 *   installShim({ window, localStorage, location, log });
 *
 * Node 测试可直接导入 createShim，或在 vm 里运行 gamebridge.js（require 需把
 * "./37sdk/sdk-MIX-BL-4.6.9" 解析为 shim.SQSDK，即不加载真实 37 SDK）。
 */

import { requestPayConfirm } from '../web/pay-confirm.js';

const DEFAULT_UID = '100001';
const ACTIVE_UID_KEY = 'xk_active_uid_v1';
const LOCAL_PID = '823';
const LOCAL_GID = '1023513';
const LOCAL_APP_ID = 'biligame0ff341cf31bf285e';

const SCREEN_WIDTH = 1080;
const SCREEN_HEIGHT = 1920;
const STATUS_BAR_HEIGHT = 24;
const CLIPBOARD_KEY = '__sqhost_clipboard__';

function isFunction(value) {
  return typeof value === 'function';
}

function makeLogger(log) {
  if (isFunction(log)) {
    return (...args) => {
      try {
        log(...args);
      } catch {
        /* 日志失败不能影响游戏流程 */
      }
    };
  }
  if (log && typeof log === 'object') {
    const fn = log.log || log.info || log.debug;
    if (isFunction(fn)) {
      return (...args) => {
        try {
          fn.apply(log, args);
        } catch {
          /* ignore */
        }
      };
    }
  }
  if (typeof console !== 'undefined' && isFunction(console.log)) {
    return (...args) => {
      try {
        console.log(...args);
      } catch {
        /* ignore */
      }
    };
  }
  return () => {};
}

function createMemoryStorage() {
  const map = new Map();
  return {
    get length() {
      return map.size;
    },
    key(index) {
      return Array.from(map.keys())[index] ?? null;
    },
    getItem(key) {
      const k = String(key);
      return map.has(k) ? map.get(k) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    clear() {
      map.clear();
    },
  };
}

function resolveStorage(env, win) {
  let storage = env.localStorage;
  if (!storage || !isFunction(storage.getItem)) {
    try {
      storage = win && win.localStorage;
    } catch {
      storage = null;
    }
  }
  if (!storage || !isFunction(storage.getItem) || !isFunction(storage.setItem)) {
    storage = createMemoryStorage();
  }
  return storage;
}

function makeSystemInfo() {
  const safeArea = {
    left: 0,
    top: STATUS_BAR_HEIGHT,
    right: SCREEN_WIDTH,
    bottom: SCREEN_HEIGHT,
    width: SCREEN_WIDTH,
    height: SCREEN_HEIGHT - STATUS_BAR_HEIGHT,
  };
  return {
    brand: 'Local',
    model: 'LocalWebView',
    pixelRatio: 1,
    screenWidth: SCREEN_WIDTH,
    screenHeight: SCREEN_HEIGHT,
    windowWidth: SCREEN_WIDTH,
    windowHeight: SCREEN_HEIGHT,
    statusBarHeight: STATUS_BAR_HEIGHT,
    safeArea,
    language: 'zh_CN',
    version: '12',
    system: 'Android 12',
    platform: 'android',
    fontSizeSetting: 16,
    SDKVersion: '4.0.0',
    benchmarkLevel: 20,
    deviceType: 'phone',
    host: { env: 'local' },
  };
}

function makeWindowInfo() {
  return makeSystemInfo();
}

function makeLaunchOptions() {
  return {
    path: '',
    scene: 1001,
    query: {},
    shareTicket: '',
    referrerInfo: { appId: '', extraData: {} },
    forwardMaterials: [],
    apiCategory: 'default',
    launchFrom: '',
    launchType: 'default',
  };
}

function normalizeUid(value) {
  if (typeof value === 'number' && Number.isFinite(value)) value = String(Math.trunc(value));
  if (typeof value !== 'string') return '';
  const uid = value.trim();
  return /^\d+$/.test(uid) ? uid : '';
}

function resolveLoginUid(envUid, storage) {
  const explicit = normalizeUid(envUid);
  if (explicit) return explicit;
  if (storage && isFunction(storage.getItem)) {
    try {
      const stored = normalizeUid(storage.getItem(ACTIVE_UID_KEY));
      if (stored) return stored;
    } catch {
      /* fall through to the legacy default */
    }
  }
  return DEFAULT_UID;
}

function loginData(uid = DEFAULT_UID) {
  const normalized = normalizeUid(uid) || DEFAULT_UID;
  return {
    uid: normalized,
    token: 'local-token-' + normalized,
    pid: LOCAL_PID,
    gid: LOCAL_GID,
    openid: 'open-' + normalized,
    user: { uid: normalized },
  };
}

function classifyRequestUrl(url) {
  const u = String(url || '');
  if (/8rn4u\.com/i.test(u)) return '37';
  if (/37\.com\.cn/i.test(u) || /37mobile\.com/i.test(u)) return '37';
  if (/bilibili\.com/i.test(u)) return 'bilibili';
  if (/biligame\.com/i.test(u)) return 'biligame';
  if (/shan-?yu/i.test(u) || /37hwin/i.test(u)) return 'analytics';
  if (/akbing\.com/i.test(u)) return 'game';
  if (/^(https?:)?\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\])(:\d+)?(\/|$)/i.test(u)) return 'local';
  if (/^file:/i.test(u)) return 'local';
  if (/^data:/i.test(u)) return 'data';
  return 'other';
}

/**
 * 创建 shim 对象（不修改 window/globalThis）。
 * @param {{window?: object, localStorage?: Storage, location?: object, log?: Function|object}} env
 */
export function createShim(env = {}) {
  const hostGlobal = typeof globalThis !== 'undefined' ? globalThis : {};
  const win = env.window || hostGlobal.window || hostGlobal;
  const writeLog = makeLogger(env.log);
  const storage = resolveStorage(env, win);
  function currentLoginData() {
    return loginData(resolveLoginUid(env.uid, storage));
  }
  const location = env.location || win.location || {
    href: 'http://127.0.0.1:8088/',
    origin: 'http://127.0.0.1:8088',
    protocol: 'http:',
    host: '127.0.0.1:8088',
    hostname: '127.0.0.1',
    port: '8088',
    pathname: '/',
    search: '',
    hash: '',
  };

  /** bl.request 的全部 URL 记录（验收用：确认没有任何真实外发） */
  const __requests = [];
  /** bl.reportScene 的埋点记录 */
  const __reports = [];
  /** bl.login 与 SQSDK.login 的登录记录（仅本地） */
  const __logins = [];
  /** bl.shareAppMessage / bl.requestRecharge 等记录 */
  const __shares = [];

  function call(fn, arg) {
    if (!isFunction(fn)) return undefined;
    try {
      return fn(arg);
    } catch (err) {
      writeLog('[host-shim] callback threw:', err);
      return undefined;
    }
  }

  function okResult(opts, result) {
    if (!opts) return;
    call(opts.success, result);
    call(opts.complete, result);
  }

  function failResult(opts, result) {
    if (!opts) return;
    call(opts.fail, result);
    call(opts.complete, result);
  }

  function nextTick(fn) {
    if (typeof setTimeout === 'function') return setTimeout(fn, 0);
    if (typeof queueMicrotask === 'function') return queueMicrotask(fn);
    if (typeof Promise !== 'undefined') return Promise.resolve().then(fn);
    return fn();
  }

  // ---------------------------------------------------------------------------
  // 本地存储（bl.getStorageSync / setStorageSync 等）
  // 以 JSON 文本保存，行为对齐 B站/微信：getStorageSync 返回解析后的值，键不存在返回 ''。
  // ---------------------------------------------------------------------------

  function storageGetSync(key) {
    let raw;
    try {
      raw = storage.getItem(String(key));
    } catch {
      return '';
    }
    if (raw === null || raw === undefined) return '';
    try {
      return JSON.parse(raw);
    } catch {
      return '';
    }
  }

  function storageSetSync(key, data) {
    let serialized;
    try {
      serialized = JSON.stringify(data);
    } catch {
      serialized = JSON.stringify(String(data));
    }
    if (serialized === undefined) serialized = 'null';
    try {
      storage.setItem(String(key), serialized);
    } catch (err) {
      writeLog('[host-shim] setStorageSync failed:', err);
    }
  }

  function storageRemoveSync(key) {
    try {
      storage.removeItem(String(key));
    } catch {
      /* ignore */
    }
  }

  function storageClearSync() {
    try {
      const preserved = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && k.startsWith('xk_')) preserved.push(k);
      }
      const keep = new Set(preserved);
      const toRemove = [];
      for (let i = 0; i < storage.length; i++) {
        const k = storage.key(i);
        if (k && !keep.has(k)) toRemove.push(k);
      }
      for (const k of toRemove) storage.removeItem(k);
    } catch {
      /* ignore */
    }
  }

  function clipboardGet() {
    return storageGetSync(CLIPBOARD_KEY);
  }

  function clipboardSet(value) {
    storageSetSync(CLIPBOARD_KEY, String(value ?? ''));
  }

  // ---------------------------------------------------------------------------
  // 生命周期 / 更新管理 / 弹窗 / 分享 / 广告
  // ---------------------------------------------------------------------------

  const showListeners = new Set();
  const hideListeners = new Set();
  const memoryWarningListeners = new Set();
  const shareListeners = new Set();

  function createUpdateManager() {
    const checkListeners = [];
    const readyListeners = [];
    const failedListeners = [];

    return {
      onCheckForUpdate(cb) {
        if (isFunction(cb)) checkListeners.push(cb);
      },
      offCheckForUpdate(cb) {
        const i = checkListeners.indexOf(cb);
        if (i >= 0) checkListeners.splice(i, 1);
      },
      checkUpdate(opts) {
        const result = { hasUpdate: false, errMsg: 'checkUpdate:ok' };
        for (const cb of checkListeners.slice()) call(cb, { hasUpdate: false });
        if (isFunction(opts)) {
          call(opts, result);
        } else {
          okResult(opts, result);
        }
      },
      onUpdateReady(cb) {
        if (isFunction(cb)) readyListeners.push(cb);
      },
      onUpdateFailed(cb) {
        if (isFunction(cb)) failedListeners.push(cb);
      },
      applyUpdate(opts) {
        const result = { errMsg: 'applyUpdate:ok' };
        if (isFunction(opts)) {
          call(opts, result);
        } else {
          okResult(opts, result);
        }
      },
      // 供本地宿主显式触发（默认不会发生更新）
      __emitReady() {
        for (const cb of readyListeners.slice()) call(cb, { errMsg: 'updateReady' });
      },
      __emitFailed() {
        for (const cb of failedListeners.slice()) call(cb, { errMsg: 'updateFailed' });
      },
    };
  }

  function createRewardedVideoAd() {
    const listeners = {
      load: new Set(),
      error: new Set(),
      close: new Set(),
      show: new Set(),
    };
    const ad = {
      load() {
        nextTick(() => {
          for (const cb of listeners.load) call(cb, { errMsg: 'rewardedVideoAd load:ok' });
        });
        return Promise.resolve();
      },
      show() {
        nextTick(() => {
          for (const cb of listeners.show) call(cb, { errMsg: 'rewardedVideoAd show:ok' });
          for (const cb of listeners.close) call(cb, { isEnded: true, errMsg: 'rewardedVideoAd close:ok' });
        });
        return Promise.resolve();
      },
      onLoad(cb) {
        if (isFunction(cb)) listeners.load.add(cb);
      },
      offLoad(cb) {
        if (isFunction(cb)) listeners.load.delete(cb);
        else listeners.load.clear();
      },
      onError(cb) {
        if (isFunction(cb)) listeners.error.add(cb);
      },
      offError(cb) {
        if (isFunction(cb)) listeners.error.delete(cb);
        else listeners.error.clear();
      },
      onClose(cb) {
        if (isFunction(cb)) listeners.close.add(cb);
      },
      offClose(cb) {
        if (isFunction(cb)) listeners.close.delete(cb);
        else listeners.close.clear();
      },
      onShow(cb) {
        if (isFunction(cb)) listeners.show.add(cb);
      },
      offShow(cb) {
        if (isFunction(cb)) listeners.show.delete(cb);
        else listeners.show.clear();
      },
      destroy() {
        for (const set of Object.values(listeners)) set.clear();
      },
    };
    return ad;
  }

  function createInterstitialAd() {
    return createRewardedVideoAd();
  }

  function createInnerAudioContext() {
    const listeners = {
      play: new Set(),
      pause: new Set(),
      stop: new Set(),
      ended: new Set(),
      error: new Set(),
    };
    const audio = {
      src: '',
      autoplay: false,
      loop: false,
      volume: 1,
      playbackRate: 1,
      duration: 0,
      currentTime: 0,
      paused: true,
      play() {
        this.paused = false;
        nextTick(() => {
          for (const cb of listeners.play) call(cb, { errMsg: 'audio play:ok' });
        });
      },
      pause() {
        this.paused = true;
        nextTick(() => {
          for (const cb of listeners.pause) call(cb, { errMsg: 'audio pause:ok' });
        });
      },
      stop() {
        this.paused = true;
        nextTick(() => {
          for (const cb of listeners.stop) call(cb, { errMsg: 'audio stop:ok' });
        });
      },
      seek() {},
      destroy() {
        for (const set of Object.values(listeners)) set.clear();
      },
      onPlay(cb) {
        if (isFunction(cb)) listeners.play.add(cb);
      },
      offPlay(cb) {
        if (isFunction(cb)) listeners.play.delete(cb);
        else listeners.play.clear();
      },
      onPause(cb) {
        if (isFunction(cb)) listeners.pause.add(cb);
      },
      offPause(cb) {
        if (isFunction(cb)) listeners.pause.delete(cb);
        else listeners.pause.clear();
      },
      onStop(cb) {
        if (isFunction(cb)) listeners.stop.add(cb);
      },
      offStop(cb) {
        if (isFunction(cb)) listeners.stop.delete(cb);
        else listeners.stop.clear();
      },
      onEnded(cb) {
        if (isFunction(cb)) listeners.ended.add(cb);
      },
      offEnded(cb) {
        if (isFunction(cb)) listeners.ended.delete(cb);
        else listeners.ended.clear();
      },
      onError(cb) {
        if (isFunction(cb)) listeners.error.add(cb);
      },
      offError(cb) {
        if (isFunction(cb)) listeners.error.delete(cb);
        else listeners.error.clear();
      },
    };
    return audio;
  }

  // ---------------------------------------------------------------------------
  // bl / wx（同一个对象）
  // ---------------------------------------------------------------------------

  const bl = {
    // 系统信息与启动参数
    getSystemInfoSync() {
      return makeSystemInfo();
    },
    getSystemInfo(opts) {
      okResult(opts, makeSystemInfo());
    },
    getWindowInfo() {
      return makeWindowInfo();
    },
    getLaunchOptionsSync() {
      return makeLaunchOptions();
    },
    getEnterOptionsSync() {
      return makeLaunchOptions();
    },
    getAppAuthorizeSetting() {
      return { albumAuthorized: 'authorized', cameraAuthorized: 'authorized', locationAuthorized: 'authorized' };
    },
    getDeviceInfo() {
      return { cpuType: '', memorySize: '' };
    },
    getAccountInfoSync() {
      return {
        miniProgram: { appId: LOCAL_APP_ID, envVersion: 'develop', version: '' },
        plugin: {},
      };
    },
    getNetworkType(opts) {
      okResult(opts, { networkType: 'wifi', errMsg: 'getNetworkType:ok' });
    },
    canIUse() {
      return true;
    },
    getMenuButtonBoundingClientRect() {
      return {
        top: 32,
        bottom: 64,
        left: 950,
        right: 1037,
        width: 87,
        height: 32,
      };
    },

    // 生命周期
    onShow(cb) {
      if (isFunction(cb)) showListeners.add(cb);
    },
    offShow(cb) {
      if (isFunction(cb)) showListeners.delete(cb);
      else showListeners.clear();
    },
    onHide(cb) {
      if (isFunction(cb)) hideListeners.add(cb);
    },
    offHide(cb) {
      if (isFunction(cb)) hideListeners.delete(cb);
      else hideListeners.clear();
    },
    onMemoryWarning(cb) {
      if (isFunction(cb)) memoryWarningListeners.add(cb);
    },
    offMemoryWarning(cb) {
      if (isFunction(cb)) memoryWarningListeners.delete(cb);
      else memoryWarningListeners.clear();
    },
    setKeepScreenOn(opts) {
      okResult(opts, { errMsg: 'setKeepScreenOn:ok' });
    },
    triggerGC(opts) {
      okResult(opts, { errMsg: 'triggerGC:ok' });
    },

    // 更新 / 退出 / 跳转
    getUpdateManager() {
      return createUpdateManager();
    },
    restartMiniProgram(opts) {
      okResult(opts, { errMsg: 'restartMiniProgram:ok' });
    },
    exitMiniProgram(opts) {
      okResult(opts, { errMsg: 'exitMiniProgram:ok' });
    },
    navigateToMiniProgram(opts) {
      okResult(opts, { errMsg: 'navigateToMiniProgram:ok' });
    },

    // 弹窗 / 提示 / 客服
    showModal(opts) {
      okResult(opts, {
        confirm: false,
        cancel: true,
        errMsg: 'showModal:ok',
      });
    },
    showToast(opts) {
      okResult(opts, { errMsg: 'showToast:ok' });
    },
    showLoading(opts) {
      okResult(opts, { errMsg: 'showLoading:ok' });
    },
    hideLoading(opts) {
      okResult(opts, { errMsg: 'hideLoading:ok' });
    },
    openCustomerServiceConversation(opts) {
      okResult(opts, { errMsg: 'openCustomerServiceConversation:ok' });
    },

    // 游戏圈 / 场景
    createGameClubButton(info) {
      const button = {
        info,
        __visible: false,
        __destroyed: false,
        show() {
          if (!button.__destroyed) button.__visible = true;
        },
        hide() {
          if (!button.__destroyed) button.__visible = false;
        },
        destroy() {
          button.__destroyed = true;
          button.__visible = false;
        },
        onTap(cb) {
          button.__tap = cb;
        },
        offTap() {
          button.__tap = null;
        },
      };
      return button;
    },
    reportScene(opts) {
      __reports.push({
        sceneId: opts && opts.sceneId,
        costTime: opts && opts.costTime,
        ts: Date.now(),
      });
      okResult(opts, { errMsg: 'reportScene:ok' });
    },
    navigateToScene(opts) {
      okResult(opts, { errMsg: 'navigateToScene:ok' });
    },
    checkScene(opts) {
      okResult(opts, { errMsg: 'checkScene:ok', isExist: false });
    },

    // 剪贴板
    setClipboardData(opts) {
      clipboardSet(opts && opts.data);
      okResult(opts, { errMsg: 'setClipboardData:ok' });
    },
    getClipboardData(opts) {
      okResult(opts, { errMsg: 'getClipboardData:ok', data: clipboardGet() || '' });
    },

    // 登录 / 会话 / 设置
    login(opts) {
      const login = currentLoginData();
      __logins.push({ ts: Date.now(), source: 'bl.login', uid: login.uid });
      okResult(opts, {
        errMsg: 'login:ok',
        code: 0,
        authCode: 'local-auth-code',
        data: { uid: login.uid, token: login.token },
      });
    },
    checkSession(opts) {
      okResult(opts, { errMsg: 'checkSession:ok', errCode: 0 });
    },
    getSetting(opts) {
      okResult(opts, {
        errMsg: 'getSetting:ok',
        authSetting: {},
        subscriptionsSetting: { mainSwitch: false, itemSettings: {} },
        miniprogramAuthSetting: {},
      });
    },
    authorize(opts) {
      okResult(opts, { errMsg: 'authorize:ok' });
    },
    getUserProfile(opts) {
      okResult(opts, {
        errMsg: 'getUserProfile:ok',
        userInfo: {
          nickName: '本地玩家',
          avatarUrl: '',
          gender: 0,
          language: 'zh_CN',
          city: '',
          province: '',
          country: '',
        },
      });
    },
    getUserInfo(opts) {
      okResult(opts, {
        errMsg: 'getUserInfo:ok',
        userInfo: {
          nickName: '本地玩家',
          avatarUrl: '',
          gender: 0,
          language: 'zh_CN',
          city: '',
          province: '',
          country: '',
        },
      });
    },

    // 本地存储
    getStorageSync(key) {
      return storageGetSync(key);
    },
    setStorageSync(key, data) {
      storageSetSync(key, data);
    },
    removeStorageSync(key) {
      storageRemoveSync(key);
    },
    clearStorageSync() {
      storageClearSync();
    },
    getStorage(opts) {
      if (!opts || typeof opts.key !== 'string') {
        failResult(opts, { errMsg: 'getStorage:fail parameter error: parameter.key should be String' });
        return;
      }
      const raw = (() => {
        try {
          return storage.getItem(opts.key);
        } catch {
          return null;
        }
      })();
      if (raw === null || raw === undefined) {
        failResult(opts, { errMsg: 'getStorage:fail data not found' });
        return;
      }
      let data;
      try {
        data = JSON.parse(raw);
      } catch {
        data = null;
      }
      okResult(opts, { errMsg: 'getStorage:ok', data });
    },
    setStorage(opts) {
      if (!opts || typeof opts.key !== 'string') {
        failResult(opts, { errMsg: 'setStorage:fail parameter error: parameter.key should be String' });
        return;
      }
      storageSetSync(opts.key, opts.data);
      okResult(opts, { errMsg: 'setStorage:ok' });
    },
    removeStorage(opts) {
      if (!opts || typeof opts.key !== 'string') {
        failResult(opts, { errMsg: 'removeStorage:fail parameter error: parameter.key should be String' });
        return;
      }
      storageRemoveSync(opts.key);
      okResult(opts, { errMsg: 'removeStorage:ok' });
    },
    clearStorage(opts) {
      storageClearSync();
      okResult(opts, { errMsg: 'clearStorage:ok' });
    },
    getStorageInfoSync() {
      const keys = [];
      try {
        for (let i = 0; i < Number(storage.length || 0); i += 1) {
          const k = storage.key(i);
          if (typeof k === 'string') keys.push(k);
        }
      } catch {
        /* ignore */
      }
      return { keys, currentSize: 0, limitSize: 10240 };
    },
    getStorageInfo(opts) {
      okResult(opts, { ...bl.getStorageInfoSync(), errMsg: 'getStorageInfo:ok' });
    },

    // 分享
    shareAppMessage(opts) {
      __shares.push({
        type: 'shareAppMessage',
        title: opts && opts.title,
        query: opts && opts.query,
        ts: Date.now(),
      });
      okResult(opts, { errMsg: 'shareAppMessage:ok' });
    },
    showShareMenu(opts) {
      okResult(opts, { errMsg: 'showShareMenu:ok' });
    },
    onShareAppMessage(cb) {
      if (isFunction(cb)) shareListeners.add(cb);
    },
    offShareAppMessage(cb) {
      if (isFunction(cb)) shareListeners.delete(cb);
      else shareListeners.clear();
    },

    // 充值 / 订阅 / 快捷方式
    requestRecharge(opts) {
      okResult(opts, {
        errMsg: 'requestRecharge:ok',
        code: 0,
        state: 0,
        data: {},
      });
    },
    requestSubscribeMessage(opts) {
      okResult(opts, {
        errMsg: 'requestSubscribeMessage:ok',
        code: 0,
        state: 0,
        data: {},
      });
    },
    checkShortcut(opts) {
      okResult(opts, { errMsg: 'checkShortcut:ok', exist: false });
    },
    addShortcut(opts) {
      okResult(opts, { errMsg: 'addShortcut:ok' });
    },

    // 广告 / 音频
    createRewardedVideoAd() {
      return createRewardedVideoAd();
    },
    createInterstitialAd() {
      return createInterstitialAd();
    },
    createBannerAd() {
      return null;
    },
    createGridAd() {
      return null;
    },
    createInnerAudioContext() {
      return createInnerAudioContext();
    },
    setEnableDebug(opts) {
      okResult(opts, { errMsg: 'setEnableDebug:ok' });
    },
    getLogManager() {
      return {
        log() {},
        info() {},
        warn() {},
        error() {},
        debug() {},
        setFilterMsg() {},
        addFilterMsg() {},
      };
    },

    // wx 兼容：子包加载
    loadSubpackage(opts) {
      const name = opts && opts.name;
      okResult(opts, { errMsg: `loadSubpackage:ok ${name || ''}`.trim() });
      return {
        onProgressUpdate(cb) {
          if (isFunction(cb)) {
            nextTick(() => {
              call(cb, {
                progress: 100,
                totalBytesWritten: 0,
                totalBytesExpectedToWrite: 0,
                errMsg: 'loadSubpackage:ok',
              });
            });
          }
        },
        offProgressUpdate() {},
      };
    },

    // -------------------------------------------------------------------------
    // 唯一网络入口：全部本地成功，绝不 fetch/XHR；URL 记入 __requests。
    // -------------------------------------------------------------------------
    request(opts = {}) {
      const url = String(opts.url || '');
      const method = String(opts.method || 'GET').toUpperCase();
      const entry = {
        url,
        method,
        category: classifyRequestUrl(url),
        ts: Date.now(),
      };
      __requests.push(entry);
      writeLog(`[host-shim] bl.request (local-only) ${method} ${url}`);
      const result = {
        data: { state: 0, msg: 'ok' },
        statusCode: 200,
        header: {},
        errMsg: 'request:ok',
      };
      okResult(opts, result);
      return {
        abort() {},
        onHeadersReceived() {},
        offHeadersReceived() {},
        onProgressUpdate() {},
        offProgressUpdate() {},
        onChunkReceived() {},
        offChunkReceived() {},
      };
    },
  };

  // wx 与 bl 指向同一对象（契约要求 wx === bl）
  bl.wx = bl;
  bl.self = bl;

  // ---------------------------------------------------------------------------
  // SQSDK（替换真实 37 SDK；方案 A）
  // ---------------------------------------------------------------------------

  function sdkSuccess() {
    return { state: 0, code: 0, msg: 'ok', data: {} };
  }

  function invokeFirstCallback(args, result) {
    for (const arg of args) {
      if (isFunction(arg)) {
        return call(arg, result);
      }
      if (arg && typeof arg === 'object') {
        if (isFunction(arg.success)) {
          call(arg.success, result);
          call(arg.complete, result);
          return undefined;
        }
      }
    }
    return undefined;
  }

  const sqsdkTarget = {
    init(params, ok, fail) {
      call(ok, { state: 0 });
    },
    getCpParams(params, cb) {
      call(cb, { state: 0, data: { region_id: 1 } });
    },
    login(info, ok, fail) {
      const login = currentLoginData();
      __logins.push({ ts: Date.now(), source: 'SQSDK.login', uid: login.uid });
      call(ok, login);
    },
    pay(info, ok, fail) {
      // Local confirmation only: no real payment or network request is made.
      // The game's normal success callback drives whatever follows.
      let success = ok;
      let failure = fail;
      if (ok && typeof ok === 'object') {
        success = ok.success;
        failure = ok.fail;
      }
      requestPayConfirm(win, info, {
        ok: () => call(success, sdkSuccess()),
        fail: (result) => call(failure, result),
      }, { log: writeLog });
    },
  };

  const genericSdkMethods = [
    'initSubscribe',
    'createRole',
    'submitRole',
    'enterGame',
    'upgradeRole',
    'roleLevelUp',
    'pay',
    'payCallbackReport',
    'dataReport',
    'dataReportCP',
    'mediaReport',
    'setShare',
    'share',
    'afterActive',
    'afterLogin',
    'beforePay',
    'checkUserSubscribe',
    'showSubscribe',
    'addShortcut',
    'getRemainder',
    'createRewardedVideoAd',
    'showRewardedVideoAd',
    'createInterstitialAd',
    'showInterstitialAd',
    'requestSubscribeSystemMessage',
    'showWxPage',
    'getGameClubData',
    'showShareImageMenu',
    'checkIsAddedToMyMiniProgram',
    'navigateToMiniProgram',
    'uploadImageToWechatMoment',
    'initCreateChallenge',
    'onChallengeStart',
    'middleUpdate',
    'abortChallenge',
    'endChallenge',
    'onRewardReceive',
    'getScore',
    'startGuideScene',
    'overGuideScene',
    'getPayAppProductList',
    'showWeCare',
    'recommendToFriend',
    'showGiftToFriend',
    'openBusinessView',
    'navigation',
    'getSubscribeStatus',
    'requestSubscribeMessage',
    'logout',
    'showRActivity',
    'checkRActivity',
    'createGameClubButton',
    'getUserInfo',
    'setUserInfo',
  ];

  for (const name of genericSdkMethods) {
    if (!(name in sqsdkTarget)) {
      sqsdkTarget[name] = function (...args) {
        invokeFirstCallback(args, sdkSuccess());
      };
    }
  }

  Object.defineProperty(sqsdkTarget, '__isLocalHostShim', {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false,
  });

  const sqsdkFallbackCache = new Map();
  const SQSDK = new Proxy(sqsdkTarget, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol') return Reflect.get(target, prop, receiver);
      if (prop === 'then' || prop === 'toJSON' || prop === '__esModule' || prop === 'default') {
        return undefined;
      }
      if (prop in target) return Reflect.get(target, prop, receiver);
      if (!sqsdkFallbackCache.has(prop)) {
        sqsdkFallbackCache.set(prop, function (...args) {
          invokeFirstCallback(args, sdkSuccess());
        });
      }
      return sqsdkFallbackCache.get(prop);
    },
  });

  // ---------------------------------------------------------------------------
  // SQSubscribeSDK（游戏 xkfInitSubMess 读 globalThis.SQSubscribeSDK）
  // ---------------------------------------------------------------------------

  const sqSubTarget = {
    init(...args) {
      invokeFirstCallback(args, { code: 0 });
    },
    showSubscribe(...args) {
      invokeFirstCallback(args, { code: 0, state: 0, msg: 'ok', data: {} });
    },
    checkUserSubscribe(...args) {
      invokeFirstCallback(args, { code: 0, state: 0, msg: 'ok', data: { subscribe: [] } });
    },
    requestSubscribeMessage(...args) {
      invokeFirstCallback(args, { code: 0, state: 0, msg: 'ok', data: {} });
    },
  };

  Object.defineProperty(sqSubTarget, '__isLocalHostShim', {
    value: true,
    enumerable: false,
    configurable: false,
    writable: false,
  });

  const sqSubFallbackCache = new Map();
  const SQSubscribeSDK = new Proxy(sqSubTarget, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol') return Reflect.get(target, prop, receiver);
      if (prop === 'then' || prop === 'toJSON' || prop === '__esModule' || prop === 'default') {
        return undefined;
      }
      if (prop in target) return Reflect.get(target, prop, receiver);
      if (!sqSubFallbackCache.has(prop)) {
        sqSubFallbackCache.set(prop, function (...args) {
          invokeFirstCallback(args, { code: 0, state: 0, msg: 'ok', data: {} });
        });
      }
      return sqSubFallbackCache.get(prop);
    },
  });

  // ---------------------------------------------------------------------------
  // 全局日志函数
  // ---------------------------------------------------------------------------

  const bclfdayin = (...args) => {
    writeLog('[bclfdayin]', ...args);
  };
  const xknetprint = (...args) => {
    writeLog('[xknetprint]', ...args);
  };

  // ---------------------------------------------------------------------------
  // sdkObj 兜底（gamebridge.js 正常加载后会用自己 inline 的 sdkObj 覆盖）
  // ---------------------------------------------------------------------------

  const sdkObj = {
    setOnshowFunc(cb) {
      if (isFunction(cb)) bl.onShow(cb);
    },
    getDevInfo() {
      return { sysInfo: makeSystemInfo(), launchInfo: makeLaunchOptions() };
    },
    errorCatch(e) {
      writeLog('[host-shim] sdkObj.errorCatch:', e);
    },
    inService(e) {
      bl.openCustomerServiceConversation(e || {});
    },
    checkUpdate() {
      const manager = bl.getUpdateManager();
      manager.checkUpdate({
        success: () => {},
      });
    },
    onLight() {
      bl.setKeepScreenOn({ keepScreenOn: true });
    },
    quitGame() {
      bl.exitMiniProgram({});
    },
    jumpMini(appId, path) {
      bl.navigateToMiniProgram({ appId, path });
    },
    createClubBtn() {
      const info = makeWindowInfo();
      const scale = info.windowWidth / 720;
      return bl.createGameClubButton({
        type: 'image',
        image: 'https://cdn-dhxk.akbing.com/formal/newwxxk/xkclubimg.png',
        icon: 'white',
        style: {
          left: 360 * scale - (196 * scale) / 2,
          top: (890 * scale + (1280 * scale) / 2) - (72 * scale) / 2,
          width: 196 * scale,
          height: 72 * scale,
        },
      });
    },
    createGameClubButton(info) {
      return bl.createGameClubButton(info || {});
    },
    clipboard(data) {
      bl.setClipboardData({ data });
    },
    entgame() {
      bl.reportScene({ sceneId: 7, costTime: 350 });
    },
    openSideBar(cb) {
      bl.navigateToScene({
        scene: 'sidebar',
        success: () => call(cb),
        fail: () => call(cb),
      });
    },
    checkScene(cb) {
      bl.checkScene({
        scene: 'sidebar',
        success: (res) => call(cb, !!(res && res.isExist)),
        fail: () => call(cb, false),
      });
    },
    xkfChkAddTable() {
      return true;
    },
    reportScene(sceneId, costTime) {
      bl.reportScene({ sceneId, costTime: costTime || 0 });
    },
    getGameClubData(e, cb) {
      call(cb, { state: 0, data: [] });
    },
    showRActivity(opts) {
      okResult(opts, { errMsg: 'showRActivity:ok' });
    },
    checkRActivity(opts) {
      okResult(opts, { errMsg: 'checkRActivity:ok' });
    },
  };
  sdkObj.xkfWxOnShow = sdkObj.setOnshowFunc;
  sdkObj.xkfGetGameClubData = sdkObj.getGameClubData;

  // ---------------------------------------------------------------------------
  // 组装并暴露 shim
  // ---------------------------------------------------------------------------

  function emitShow(opts) {
    const payload = Object.assign(makeLaunchOptions(), opts && typeof opts === 'object' ? opts : {});
    if (!payload.query || typeof payload.query !== 'object') payload.query = {};
    for (const cb of showListeners) call(cb, payload);
  }

  function emitHide() {
    for (const cb of hideListeners) call(cb);
  }

  function emitMemoryWarning() {
    for (const cb of memoryWarningListeners) call(cb, { level: 10 });
  }

  const globals = {
    isBilibili: true,
    bclfdayin,
    xknetprint,
  };

  const shim = {
    bl,
    wx: bl,
    SQSDK,
    SQSubscribeSDK,
    sdkObj,
    globals,
    location,
    systemInfo: makeSystemInfo(),
    __requests,
    __reports,
    __logins,
    __shares,
    emitShow,
    emitHide,
    emitMemoryWarning,
    log: writeLog,
  };

  return shim;
}

/** 兼容 §2.7 中的命名（createHostShim） */
export const createHostShim = createShim;

function defineSQSDK(target, shim, protect) {
  if (!protect) {
    try {
      target.SQSDK = shim.SQSDK;
    } catch {
      /* ignore */
    }
    return;
  }
  const holder = { value: shim.SQSDK };
  try {
    Object.defineProperty(target, 'SQSDK', {
      configurable: true,
      enumerable: true,
      get() {
        return holder.value;
      },
      set(value) {
        // 只允许本地 shim；真实 37 SDK 的赋值（gamebridge.js 顶层）会被忽略，
        // 保证方案 A 下 window.SQSDK 始终是本地实现。
        if (value && (value === shim.SQSDK || value.__isLocalHostShim === true)) {
          holder.value = value;
        }
      },
    });
  } catch {
    try {
      target.SQSDK = shim.SQSDK;
    } catch {
      /* ignore */
    }
  }
}

/**
 * 安装到 window / globalThis（浏览器里两者通常是同一个对象）。
 * @param {{window?: object, globalThis?: object, localStorage?: Storage, location?: object, log?: Function|object, protectSQSDK?: boolean}} env
 * @returns shim
 */
export function installShim(env = {}) {
  const hostGlobal = typeof globalThis !== 'undefined' ? globalThis : {};
  const win = env.window || hostGlobal.window || hostGlobal;
  const shim = createShim({ ...env, window: win });
  const targets = [];
  const addTarget = (target) => {
    if (target && typeof target === 'object' && !targets.includes(target)) targets.push(target);
  };
  addTarget(win);
  addTarget(env.globalThis && typeof env.globalThis === 'object' ? env.globalThis : null);
  // 契约要求同时安装到 globalThis；某些调用方会显式传 installGlobalThis:false。
  if (env.installGlobalThis !== false) addTarget(hostGlobal);

  const protect = env.protectSQSDK !== false;

  for (const target of targets) {
    target.bl = shim.bl;
    target.wx = shim.bl;
    target.SQSubscribeSDK = shim.SQSubscribeSDK;
    defineSQSDK(target, shim, protect);
    target.isBilibili = true;
    target.bclfdayin = shim.globals.bclfdayin;
    target.xknetprint = shim.globals.xknetprint;
    if (target.sdkObj == null) target.sdkObj = shim.sdkObj;
    target.__SQHostShim = shim;
  }

  shim.log(
    '[host-shim] installed: bl/wx/SQSDK/SQSubscribeSDK local-only; requests recorded in shim.__requests'
  );
  return shim;
}

export default {
  createShim,
  createHostShim,
  installShim,
};
