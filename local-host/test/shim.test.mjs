import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  createShim,
  installShim,
  createHostShim,
} from '../shim/index.js';

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(TEST_DIR, '../..');
const GAME_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(PROJECT_ROOT, '..'));
const GAMEBRIDGE_PATH = path.join(GAME_ROOT, 'app', 'gamebridge.js');

function makeMemoryStorage() {
  const data = new Map();
  return {
    getItem(key) {
      const k = String(key);
      return data.has(k) ? data.get(k) : null;
    },
    setItem(key, value) {
      data.set(String(key), String(value));
    },
    removeItem(key) {
      data.delete(String(key));
    },
    clear() {
      data.clear();
    },
    get length() {
      return data.size;
    },
    key(index) {
      return Array.from(data.keys())[index] ?? null;
    },
  };
}

function makeEnv() {
  const localStorage = makeMemoryStorage();
  const location = {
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
  const window = { localStorage, location };
  const logs = [];
  const shim = createShim({
    window,
    localStorage,
    location,
    log: (...args) => logs.push(args),
  });
  return { shim, window, localStorage, location, logs };
}

function makeCall() {
  const calls = [];
  return { calls, fn: (...args) => calls.push(args) };
}

function makeOpts() {
  const success = makeCall();
  const fail = makeCall();
  const complete = makeCall();
  return {
    opts: { success: success.fn, fail: fail.fn, complete: complete.fn },
    success,
    fail,
    complete,
  };
}

/**
 * 将 fetch / XMLHttpRequest / WebSocket 换成记录器，确保同步测试代码完全不碰真实网络。
 * 回调必须是同步的（本文件的 shim API 都是同步回调）。
 */
function withNoNetwork(fn) {
  const originalFetch = globalThis.fetch;
  const originalXhr = globalThis.XMLHttpRequest;
  const originalWebSocket = globalThis.WebSocket;
  let calls = 0;
  globalThis.fetch = (...args) => {
    calls += 1;
    throw new Error(`real network forbidden: fetch(${String(args[0])})`);
  };
  globalThis.XMLHttpRequest = class {
    constructor() {
      calls += 1;
      throw new Error('real network forbidden: XMLHttpRequest');
    }
  };
  globalThis.WebSocket = class {
    constructor(...args) {
      calls += 1;
      throw new Error(`real network forbidden: WebSocket(${String(args[0])})`);
    }
  };
  try {
    const result = fn();
    return { result, calls };
  } finally {
    globalThis.fetch = originalFetch;
    if (originalXhr === undefined) delete globalThis.XMLHttpRequest;
    else globalThis.XMLHttpRequest = originalXhr;
    if (originalWebSocket === undefined) delete globalThis.WebSocket;
    else globalThis.WebSocket = originalWebSocket;
  }
}

test('exports + installShim 注入 window/globalThis，且保护本地 SQSDK', () => {
  assert.equal(typeof createShim, 'function');
  assert.equal(typeof installShim, 'function');
  assert.equal(createHostShim, createShim);

  const localStorage = makeMemoryStorage();
  const location = { href: 'http://127.0.0.1:8088/' };
  const window = { localStorage, location };
  const logs = [];
  const shim = installShim({
    window,
    localStorage,
    location,
    log: (...args) => logs.push(args),
  });

  assert.equal(window.bl, shim.bl);
  assert.equal(window.wx, shim.bl);
  assert.equal(window.wx, window.bl);
  assert.equal(window.SQSDK, shim.SQSDK);
  assert.equal(window.SQSubscribeSDK, shim.SQSubscribeSDK);
  assert.equal(window.isBilibili, true);
  assert.equal(typeof window.bclfdayin, 'function');
  assert.equal(typeof window.xknetprint, 'function');
  assert.equal(typeof window.sdkObj, 'object');
  assert.ok(window.sdkObj);
  assert.equal(window.__SQHostShim, shim);

  // 同一 realm 的 globalThis 也被注入（Node 下与 window 是两个对象）
  assert.equal(globalThis.bl, shim.bl);
  assert.equal(globalThis.wx, shim.bl);
  assert.equal(globalThis.SQSDK, shim.SQSDK);
  assert.equal(globalThis.SQSubscribeSDK, shim.SQSubscribeSDK);
  assert.equal(globalThis.isBilibili, true);
  assert.ok(globalThis.sdkObj);
  assert.equal(globalThis.__SQHostShim, shim);

  // 方案 A 保护：gamebridge.js 顶层把 window.SQSDK 赋值为真实 37 SDK 时会被忽略
  window.SQSDK = { fakeRealSdk: true };
  assert.equal(window.SQSDK, shim.SQSDK);
  assert.equal(globalThis.SQSDK, shim.SQSDK);

  // 日志通过注入的 log 回调输出
  assert.ok(logs.some((args) => String(args[0]).includes('[host-shim] installed')));
});

test('bl 系统信息 / 启动参数 / 生命周期', () => {
  const { shim } = makeEnv();
  const { bl } = shim;

  const info = bl.getSystemInfoSync();
  for (const key of [
    'statusBarHeight',
    'screenHeight',
    'screenWidth',
    'windowWidth',
    'windowHeight',
    'platform',
    'system',
    'brand',
    'model',
    'SDKVersion',
  ]) {
    assert.ok(key in info, `systemInfo 缺少 ${key}`);
  }
  assert.equal(typeof info.statusBarHeight, 'number');
  assert.equal(typeof info.screenHeight, 'number');
  assert.equal(typeof info.screenWidth, 'number');
  assert.equal(typeof info.windowWidth, 'number');
  assert.equal(typeof info.windowHeight, 'number');
  assert.equal(typeof info.SDKVersion, 'string');
  assert.equal(typeof info.safeArea, 'object');
  assert.equal(typeof info.safeArea.bottom, 'number');
  assert.equal(info.safeArea.bottom, info.screenHeight);
  assert.ok(info.SDKVersion.localeCompare('3.99.4', undefined, { numeric: true }) >= 0);

  const win = bl.getWindowInfo();
  assert.equal(win.windowWidth, info.windowWidth);
  assert.equal(win.windowHeight, info.windowHeight);
  assert.equal(typeof win.safeArea.bottom, 'number');

  const launch = bl.getLaunchOptionsSync();
  assert.deepEqual(launch.query, {});
  assert.equal(launch.scene, 1001);

  const keep = makeOpts();
  bl.setKeepScreenOn({ keepScreenOn: true, ...keep.opts });
  assert.equal(keep.success.calls.length, 1);
  assert.equal(keep.fail.calls.length, 0);

  const shown = makeCall();
  bl.onShow(shown.fn);
  shim.emitShow({ scene: 1009, query: { from: 'test' } });
  assert.equal(shown.calls.length, 1);
  assert.equal(shown.calls[0][0].scene, 1009);
  assert.equal(shown.calls[0][0].query.from, 'test');
  bl.offShow(shown.fn);
  shim.emitShow();
  assert.equal(shown.calls.length, 1);

  const hidden = makeCall();
  bl.onHide(hidden.fn);
  shim.emitHide();
  assert.equal(hidden.calls.length, 1);
  bl.offHide(hidden.fn);
  shim.emitHide();
  assert.equal(hidden.calls.length, 1);
});

test('bl.getUpdateManager / showModal / createGameClubButton / 场景与上报', () => {
  const { shim } = makeEnv();
  const { bl } = shim;

  const manager = bl.getUpdateManager();
  const checked = makeCall();
  const ready = makeCall();
  const failed = makeCall();
  manager.onCheckForUpdate(checked.fn);
  manager.onUpdateReady(ready.fn);
  manager.onUpdateFailed(failed.fn);
  let checkSuccess = null;
  manager.checkUpdate({
    success: (res) => {
      checkSuccess = res;
    },
  });
  assert.equal(checked.calls.length, 1);
  assert.equal(checked.calls[0][0].hasUpdate, false);
  assert.equal(checkSuccess.hasUpdate, false);

  const apply = makeOpts();
  manager.applyUpdate(apply.opts);
  assert.equal(apply.success.calls.length, 1);

  const modal = makeOpts();
  bl.showModal({ title: 't', content: 'c', ...modal.opts });
  assert.equal(modal.success.calls.length, 1);
  assert.equal(modal.success.calls[0][0].confirm, false);
  assert.equal(modal.success.calls[0][0].cancel, true);

  const club = bl.createGameClubButton({ type: 'image' });
  assert.equal(typeof club.show, 'function');
  assert.equal(typeof club.hide, 'function');
  assert.equal(typeof club.destroy, 'function');
  club.show();
  club.hide();
  club.destroy();

  const report = makeOpts();
  bl.reportScene({ sceneId: 7, costTime: 350, ...report.opts });
  assert.equal(report.success.calls.length, 1);
  assert.equal(shim.__reports.length, 1);
  assert.equal(shim.__reports[0].sceneId, 7);

  const scene = makeOpts();
  bl.navigateToScene({ scene: 'sidebar', ...scene.opts });
  assert.equal(scene.success.calls.length, 1);

  const checkScene = makeOpts();
  bl.checkScene({ scene: 'sidebar', ...checkScene.opts });
  assert.equal(checkScene.success.calls.length, 1);
  assert.equal(checkScene.success.calls[0][0].isExist, false);
});

test('bl 登录 / 宿主能力回调（登录、充值、订阅、快捷方式、分享、客服）', () => {
  const { shim } = makeEnv();
  const { bl, SQSDK } = shim;

  const login = makeOpts();
  bl.login(login.opts);
  assert.equal(login.success.calls.length, 1);
  const loginRes = login.success.calls[0][0];
  assert.equal(loginRes.code, 0);
  assert.equal(loginRes.data.uid, '100001');
  assert.equal(loginRes.data.token, 'local-token-100001');
  assert.equal(login.fail.calls.length, 0);

  const sdkLogin = makeCall();
  SQSDK.login({ pid: '823', gid: '1023513' }, sdkLogin.fn, () => {
    throw new Error('SQSDK.login 不应走失败回调');
  });
  assert.equal(sdkLogin.calls.length, 1);
  assert.deepEqual(sdkLogin.calls[0][0], {
    uid: '100001',
    token: 'local-token-100001',
    pid: '823',
    gid: '1023513',
    openid: 'open-100001',
    user: { uid: '100001' },
  });

  const recharge = makeOpts();
  bl.requestRecharge(recharge.opts);
  assert.equal(recharge.success.calls.length, 1);
  assert.equal(recharge.success.calls[0][0].code, 0);

  const subscribe = makeOpts();
  bl.requestSubscribeMessage(subscribe.opts);
  assert.equal(subscribe.success.calls.length, 1);

  const shortcut = makeOpts();
  bl.checkShortcut(shortcut.opts);
  assert.equal(shortcut.success.calls[0][0].exist, false);
  const addShortcut = makeOpts();
  bl.addShortcut(addShortcut.opts);
  assert.equal(addShortcut.success.calls.length, 1);

  const profile = makeOpts();
  bl.getUserProfile(profile.opts);
  assert.equal(profile.success.calls[0][0].userInfo.nickName.length > 0, true);

  const share = makeOpts();
  bl.shareAppMessage({ title: '分享', ...share.opts });
  assert.equal(share.success.calls.length, 1);
  assert.equal(shim.__shares.length, 1);
  const shareMenu = makeOpts();
  bl.showShareMenu(shareMenu.opts);
  assert.equal(shareMenu.success.calls.length, 1);

  const customer = makeOpts();
  bl.openCustomerServiceConversation(customer.opts);
  assert.equal(customer.success.calls.length, 1);

  const clip = makeOpts();
  bl.setClipboardData({ data: 'hello-local', ...clip.opts });
  assert.equal(clip.success.calls.length, 1);
  const clipGet = makeOpts();
  bl.getClipboardData(clipGet.opts);
  assert.equal(clipGet.success.calls[0][0].data, 'hello-local');

  const session = makeOpts();
  bl.checkSession(session.opts);
  assert.equal(session.success.calls.length, 1);
  const setting = makeOpts();
  bl.getSetting(setting.opts);
  assert.equal(setting.success.calls.length, 1);

  // 通话/退出/跳转/子包
  for (const [name, fn] of [
    ['restartMiniProgram', () => bl.restartMiniProgram(makeOpts().opts)],
    ['exitMiniProgram', () => bl.exitMiniProgram(makeOpts().opts)],
    ['navigateToMiniProgram', () => bl.navigateToMiniProgram(makeOpts().opts)],
    ['showToast', () => bl.showToast(makeOpts().opts)],
  ]) {
    fn();
    // 上述调用只验证不抛错（各自的 success/complete 回调在本测试不保留引用）
    assert.equal(typeof name, 'string');
  }

  const audio = bl.createInnerAudioContext();
  assert.equal(typeof audio.play, 'function');
  audio.src = 'local://bgm';
  audio.play();
  audio.pause();
  audio.destroy();
});

test('bl.createRewardedVideoAd 本地 load/show 并在异步回调里返回已看完', async () => {
  const { shim } = makeEnv();
  const ad = shim.bl.createRewardedVideoAd({ adUnitId: 'local' });
  assert.equal(typeof ad.load, 'function');
  assert.equal(typeof ad.show, 'function');
  assert.equal(typeof ad.onClose, 'function');
  assert.equal(typeof ad.onError, 'function');

  const closed = makeCall();
  const errored = makeCall();
  ad.onClose(closed.fn);
  ad.onError(errored.fn);
  const loadPromise = ad.load();
  const showPromise = ad.show();
  assert.equal(typeof loadPromise.then, 'function');
  assert.equal(typeof showPromise.then, 'function');
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(closed.calls.length, 1);
  assert.equal(closed.calls[0][0].isEnded, true);
  assert.equal(errored.calls.length, 0);
});

test('本地存储 set/get/remove/clear 双版本一致', () => {
  const { shim, localStorage } = makeEnv();
  const { bl } = shim;

  bl.setStorageSync('obj', { a: 1, nested: { b: true } });
  assert.deepEqual(bl.getStorageSync('obj'), { a: 1, nested: { b: true } });
  assert.equal(bl.getStorageSync('missing'), '');

  const set = makeOpts();
  bl.setStorage({ key: 'num', data: 42, ...set.opts });
  assert.equal(set.success.calls.length, 1);
  const get = makeOpts();
  bl.getStorage({ key: 'num', ...get.opts });
  assert.equal(get.success.calls.length, 1);
  assert.equal(get.success.calls[0][0].data, 42);

  const missing = makeOpts();
  bl.getStorage({ key: 'missing-key', ...missing.opts });
  assert.equal(missing.success.calls.length, 0);
  assert.equal(missing.fail.calls.length, 1);

  bl.removeStorageSync('num');
  assert.equal(bl.getStorageSync('num'), '');

  const remove = makeOpts();
  bl.removeStorage({ key: 'obj', ...remove.opts });
  assert.equal(remove.success.calls.length, 1);

  bl.setStorageSync('keep', 'yes');
  const info = bl.getStorageInfoSync();
  assert.ok(info.keys.includes('keep'));
  bl.clearStorageSync();
  assert.equal(bl.getStorageSync('keep'), '');
  assert.equal(localStorage.length, 0);
});

test('bl.request 所有 URL 本地成功、记录 URL、绝不触发真实网络', () => {
  const { shim, logs } = makeEnv();
  const urls = [
    'https://pvt-api.8rn4u.com/h5verify/ptoken',
    'https://game-api.8rn4u.com/api/v1/h5/adverts/cp_params',
    'https://sdk-api.8rn4u.com/api/minigame-service/v1/engine_popup/trigger',
    'https://tj-sdk-web-service.8rn4u.com/smallgame/report/cp_event',
    'https://miniapp.bilibili.com/api/applet/pre/login',
    'https://app.biligame.com/mini-games/kefu/index.html?app_id=x',
    'https://mg-api.37.com.cn/selfTest/report/add',
    'https://ta.shan-yu-tech.com/sync_js',
    'https://hw-tashushu-data.37hwin.com/api/report',
    'https://cdn-dhxk.akbing.com/formal/bilibili/ver.json',
    'http://127.0.0.1:9001/serversV15',
    'https://unknown.example.invalid/whatever',
  ];
  const expectedCategories = [
    '37',
    '37',
    '37',
    '37',
    'bilibili',
    'biligame',
    '37',
    'analytics',
    'analytics',
    'game',
    'local',
    'other',
  ];

  const { calls } = withNoNetwork(() => {
    urls.forEach((url) => {
      const o = makeOpts();
      const task = shim.bl.request({
        url,
        method: 'POST',
        data: { hello: 'local' },
        header: { 'content-type': 'application/json' },
        ...o.opts,
      });
      assert.equal(typeof task.abort, 'function');
      assert.equal(o.success.calls.length, 1, `${url} success 应调用一次`);
      assert.equal(o.fail.calls.length, 0, `${url} fail 不应调用`);
      assert.equal(o.complete.calls.length, 1, `${url} complete 应调用一次`);
      const res = o.success.calls[0][0];
      assert.equal(res.statusCode, 200);
      assert.equal(typeof res.header, 'object');
      assert.equal(res.data.state, 0);
      assert.equal(res.data.msg, 'ok');
    });
  });

  assert.equal(calls, 0, 'bl.request 不得触碰 fetch/XMLHttpRequest/WebSocket');
  assert.equal(shim.__requests.length, urls.length);
  assert.deepEqual(
    shim.__requests.map((r) => r.url),
    urls
  );
  assert.deepEqual(
    shim.__requests.map((r) => r.category),
    expectedCategories
  );
  assert.ok(shim.__requests.every((r) => typeof r.ts === 'number'));
  // 记录是同一个数组引用，便于验收时直接枚举
  const before = shim.__requests.length;
  shim.bl.request({ url: 'https://m-api.8rn4u.com/h5sdk/enter' });
  assert.equal(shim.__requests.length, before + 1);
  assert.equal(shim.__requests.at(-1).url, 'https://m-api.8rn4u.com/h5sdk/enter');

  assert.ok(logs.some((args) => String(args[0]).includes('bl.request (local-only)')));
});

test('SQSDK 回调 shape + 容忍无回调 + Proxy 兜底', () => {
  const { shim } = makeEnv();
  const { SQSDK } = shim;

  const init = makeCall();
  SQSDK.init({ gid: '1023513', appkey: '' }, init.fn, () => {
    throw new Error('init 不应走失败回调');
  });
  assert.deepEqual(init.calls[0][0], { state: 0 });

  const cp = makeCall();
  SQSDK.getCpParams({ pid: '823', gid: '1023513' }, cp.fn);
  assert.deepEqual(cp.calls[0][0], { state: 0, data: { region_id: 1 } });

  const methods = [
    'initSubscribe',
    'createRole',
    'submitRole',
    'enterGame',
    'upgradeRole',
    'roleLevelUp',
    'pay',
    'dataReport',
    'mediaReport',
    'setShare',
    'share',
    'addShortcut',
    'getGameClubData',
    'overGuideScene',
    'getRemainder',
  ];
  for (const name of methods) {
    const cb = makeCall();
    SQSDK[name]({ probe: name }, cb.fn, () => {
      throw new Error(`${name} 不应走失败回调`);
    });
    assert.equal(cb.calls.length, 1, `${name} 应回调一次`);
    assert.equal(cb.calls[0][0].state, 0, `${name} state 应为 0`);
    assert.equal(cb.calls[0][0].code, 0, `${name} code 应为 0`);
  }

  // 不传回调不能抛错（SQMiniGameSDK 的 createRole/submitRole/pay 就可能不传）
  assert.doesNotThrow(() => SQSDK.createRole({ dsid: 1 }));
  assert.doesNotThrow(() => SQSDK.submitRole({ dsid: 1 }));
  assert.doesNotThrow(() => SQSDK.pay({ doid: 'local' }));
  assert.doesNotThrow(() => SQSDK.setShare({ title: 'local' }));
  assert.doesNotThrow(() => SQSDK.mediaReport({ event_name: 'local' }));
  assert.doesNotThrow(() => SQSDK.login({}));

  // 缺失方法 Proxy 兜底
  const unknown = makeCall();
  SQSDK.definitelyMissingMethod({ x: 1 }, unknown.fn);
  assert.equal(unknown.calls.length, 1);
  assert.equal(unknown.calls[0][0].state, 0);
  assert.equal(unknown.calls[0][0].code, 0);

  // 不破坏 interop / Promise thenable 判定
  assert.equal(SQSDK.__esModule, undefined);
  assert.equal(SQSDK.then, undefined);
  assert.equal(SQSDK.default, undefined);
  assert.equal(SQSDK.__isLocalHostShim, true);
});

test('SQSubscribeSDK.init/showSubscribe code=0，其余成功', () => {
  const { shim } = makeEnv();
  const { SQSubscribeSDK } = shim;

  const init = makeCall();
  SQSubscribeSDK.init({ tmplIds: ['local'] }, init.fn);
  assert.deepEqual(init.calls[0][0], { code: 0 });

  const show = makeCall();
  SQSubscribeSDK.showSubscribe({ tmplIds: ['local'] }, show.fn);
  assert.equal(show.calls[0][0].code, 0);

  const other = makeCall();
  SQSubscribeSDK.checkUserSubscribe({ tmplIds: ['local'] }, other.fn);
  assert.equal(other.calls[0][0].code, 0);

  const missing = makeCall();
  SQSubscribeSDK.someMissingSubscribeMethod({}, missing.fn);
  assert.equal(missing.calls[0][0].code, 0);
});

test('wx 兼容（与 bl 同对象、loadSubpackage/onMemoryWarning/triggerGC/login）', () => {
  const { shim } = makeEnv();
  const { wx, bl } = shim;
  assert.equal(wx, bl);

  const sub = makeOpts();
  const task = wx.loadSubpackage({
    name: 'game',
    ...sub.opts,
  });
  assert.equal(sub.success.calls.length, 1);
  assert.equal(typeof task.onProgressUpdate, 'function');

  assert.doesNotThrow(() => wx.onMemoryWarning(() => {}));
  shim.emitMemoryWarning();
  const gc = makeOpts();
  wx.triggerGC(gc.opts);
  assert.equal(gc.success.calls.length, 1);
  assert.equal(typeof wx.getSystemInfoSync().platform, 'string');
  const login = makeOpts();
  wx.login(login.opts);
  assert.equal(login.success.calls.length, 1);
  assert.equal(login.success.calls[0][0].code, 0);
});

test('vm 中加载真实 gamebridge.js（方案 A：require 拦截为本地 SQSDK）顶层不报错', () => {
  assert.ok(fs.existsSync(GAMEBRIDGE_PATH), 'gamebridge.js 应存在');
  const source = fs.readFileSync(GAMEBRIDGE_PATH, 'utf8');

  const localStorage = makeMemoryStorage();
  const logs = [];
  let requireCalls = 0;
  let requiredId = '';
  const context = vm.createContext({
    console: {
      log() {},
      warn() {},
      error() {},
      info() {},
      debug() {},
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    require(id) {
      requireCalls += 1;
      requiredId = String(id);
      assert.match(requiredId, /37sdk\/sdk-MIX-BL-4\.6\.9/);
      // 方案 A：不加载真实 37 SDK，直接把本地 SQSDK 交给 gamebridge.js
      return shim.SQSDK;
    },
  });
  vm.runInContext('globalThis.window = globalThis; globalThis.self = globalThis;', context);

  const shim = installShim({
    window: context,
    localStorage,
    location: { href: 'http://127.0.0.1:8088/' },
    log: (...args) => logs.push(args),
    installGlobalThis: false,
  });

  const { calls } = withNoNetwork(() => {
    const script = new vm.Script(source, { filename: GAMEBRIDGE_PATH });
    script.runInContext(context);
  });
  assert.equal(calls, 0, 'gamebridge 顶层不得触发网络');
  assert.equal(requireCalls, 1);
  assert.match(requiredId, /37sdk\/sdk-MIX-BL-4\.6\.9/);

  // gamebridge 把 require 结果（我们的 SQSDK）赋给 window.SQSDK；赋值是允许的
  assert.equal(vm.runInContext('window.SQSDK', context), shim.SQSDK);
  // 真实 37 SDK 的赋值会被 SQSDK 保护拦截，保持本地实现
  vm.runInContext('window.SQSDK = { fakeRealSdk: true };', context);
  assert.equal(vm.runInContext('window.SQSDK', context), shim.SQSDK);

  // gamebridge.js 顶层导出的全局
  assert.equal(vm.runInContext('typeof globalThis.sdkObj', context), 'object');
  assert.equal(vm.runInContext('typeof globalThis.sdkObj.checkUpdate', context), 'function');
  assert.equal(vm.runInContext('globalThis.xkWaitLogin', context), true);
  assert.equal(vm.runInContext('typeof globalThis.topPx', context), 'number');
  assert.equal(vm.runInContext('typeof globalThis.bottomPx', context), 'number');
  assert.equal(vm.runInContext('bl === wx', context), true);
  assert.equal(vm.runInContext('globalThis.isBilibili', context), true);

  // gamebridge.js 的 JSON.parse 包裹仍然生效（空串 -> null）
  assert.equal(vm.runInContext("JSON.parse('')", context), null);
  assert.equal(vm.runInContext("JSON.parse('{\"a\":1}').a", context), 1);

  // 从 vm 内部调用本地 SQSDK.login 也能拿到完整字段
  const login = vm.runInContext(
    "(function(){ let out = null; SQSDK.login({}, function(r){ out = r; }); return out; })()",
    context
  );
  assert.equal(login.uid, '100001');
  assert.equal(login.token, 'local-token-100001');
  assert.equal(login.user.uid, '100001');

  // 运行 gamebridge 的 sdkObj 方法（走 bl shim）
  vm.runInContext('globalThis.bilireportVer = function() {};', context);
  assert.doesNotThrow(() => vm.runInContext('sdkObj.entgame()', context));
  assert.ok(shim.__reports.length >= 1);
  assert.doesNotThrow(() => vm.runInContext('sdkObj.onLight()', context));
  assert.doesNotThrow(() => vm.runInContext("sdkObj.clipboard('vm-clip')", context));
  const clubButton = vm.runInContext('sdkObj.createClubBtn()', context);
  assert.equal(typeof clubButton.show, 'function');
  assert.doesNotThrow(() => vm.runInContext('sdkObj.checkUpdate()', context));
  assert.equal(vm.runInContext('globalThis.bilihasUpdate', context), false);
  assert.doesNotThrow(() => vm.runInContext("sdkObj.inService({})", context));
  assert.doesNotThrow(() => vm.runInContext("sdkObj.jumpMini('local-app', '/')", context));
  assert.doesNotThrow(() => vm.runInContext('sdkObj.quitGame()', context));

  // bl.request 在 vm 内仍然只记录、不联网
  const requestResult = vm.runInContext(
    "(function(){ let out = null; bl.request({ url: 'https://pvt-api.8rn4u.com/h5verify/ptoken', success: function(r){ out = r; } }); return out; })()",
    context
  );
  assert.equal(requestResult.statusCode, 200);
  assert.ok(shim.__requests.some((r) => r.url.includes('h5verify/ptoken')));
});

test('动态身份：env.uid > localStorage xk_active_uid_v1 > 默认 100001', () => {
  const log = () => {};
  const readLogins = (shim) => {
    const blResults = [];
    const sdkResults = [];
    shim.bl.login({ success: (res) => blResults.push(res) });
    shim.SQSDK.login({ pid: '823', gid: '1023513' }, (res) => sdkResults.push(res));
    return { bl: blResults[0], sdk: sdkResults[0] };
  };

  // No window/localStorage: legacy Node fallback stays uid 100001.
  const defaultShim = createShim({ window: {}, log });
  const defaults = readLogins(defaultShim);
  assert.equal(defaults.bl.data.uid, '100001');
  assert.equal(defaults.bl.data.token, 'local-token-100001');
  assert.equal(defaults.sdk.uid, '100001');
  assert.equal(defaults.sdk.token, 'local-token-100001');
  assert.equal(defaults.sdk.openid, 'open-100001');
  assert.deepEqual(defaults.sdk.user, { uid: '100001' });

  // Browser-style active uid is picked up when no explicit env.uid is passed.
  const localStorage = makeMemoryStorage();
  localStorage.setItem('xk_active_uid_v1', '200002');
  const storedEnv = { window: { localStorage }, localStorage, log };
  const storedShim = createShim(storedEnv);
  const stored = readLogins(storedShim);
  assert.equal(stored.bl.data.uid, '200002');
  assert.equal(stored.bl.data.token, 'local-token-200002');
  assert.equal(stored.sdk.uid, '200002');
  assert.equal(stored.sdk.token, 'local-token-200002');
  assert.equal(stored.sdk.openid, 'open-200002');
  assert.deepEqual(stored.sdk.user, { uid: '200002' });
  assert.ok(storedShim.__logins.every((item) => item.uid === '200002'));

  // Explicit uid (the value selected in the account gate) wins over storage.
  const explicitShim = createShim({ ...storedEnv, uid: '300003' });
  const explicit = readLogins(explicitShim);
  assert.equal(explicit.bl.data.uid, '300003');
  assert.equal(explicit.bl.data.token, 'local-token-300003');
  assert.equal(explicit.sdk.uid, '300003');
  assert.equal(explicit.sdk.openid, 'open-300003');

  // Bad stored values must not leak into login data.
  localStorage.setItem('xk_active_uid_v1', 'not-a-number');
  const invalidShim = createShim(storedEnv);
  const invalid = readLogins(invalidShim);
  assert.equal(invalid.sdk.uid, '100001');
});
