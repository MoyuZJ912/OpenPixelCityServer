#!/usr/bin/env node
// verifier-host 独立复核脚本：host-shim 契约 + 真实 gamebridge.js 顶层加载 + 无外发。
// 运行：node integration/verify-swarm/host/shim_verify.mjs
// （若当前 node 未开启 --experimental-vm-modules，脚本会自动带参数重启自身。）
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const SELF = fileURLToPath(import.meta.url);
if (typeof vm.SourceTextModule !== 'function') {
  const r = spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', SELF, ...process.argv.slice(2)], {
    stdio: 'inherit',
  });
  process.exit(r.status === null ? 1 : r.status);
}

const HERE = path.dirname(SELF);
const ROOT = path.resolve(HERE, '../../..');
const SHIM_PATH = path.join(ROOT, 'local-host', 'shim', 'index.js');
const GAME_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(ROOT, '..'));
const GAMEBRIDGE_PATH = path.join(GAME_ROOT, 'app', 'gamebridge.js');
const MAIN_BUNDLE_PATH = path.join(GAME_ROOT, 'app', 'src', 'bundle-scripts', 'main', 'index.71f58.js');
const SDK_MAP_PATH = path.join(GAME_ROOT, '_meta', 'sdk-api-map.json');

const results = [];
let currentGroup = '';
function group(name) {
  currentGroup = name;
  console.log(`\n== ${name} ==`);
}
async function check(name, fn) {
  try {
    const detail = await fn();
    results.push({ group: currentGroup, name, ok: true, detail: detail ?? '' });
    console.log(`[PASS] ${name}${detail ? ' :: ' + detail : ''}`);
  } catch (e) {
    results.push({ group: currentGroup, name, ok: false, detail: e && e.stack ? e.stack : String(e) });
    console.log(`[FAIL] ${name} :: ${e && e.message ? e.message : e}`);
  }
}

function makeStorage() {
  const m = new Map();
  return {
    get length() {
      return m.size;
    },
    getItem(k) {
      k = String(k);
      return m.has(k) ? m.get(k) : null;
    },
    setItem(k, v) {
      m.set(String(k), String(v));
    },
    removeItem(k) {
      m.delete(String(k));
    },
    clear() {
      m.clear();
    },
    key(i) {
      return [...m.keys()][i] ?? null;
    },
  };
}

function makeLocation(origin = 'http://127.0.0.1:18090') {
  const u = new URL(origin + '/');
  return {
    href: u.href,
    origin: u.origin,
    protocol: u.protocol,
    host: u.host,
    hostname: u.hostname,
    port: u.port,
    pathname: '/',
    search: '',
    hash: '',
  };
}

/**
 * 在独立 vm realm 中加载并安装 shim（源文件就是磁盘上的 local-host/shim/index.js）。
 * 同时放入假 fetch/XMLHttpRequest/WebSocket 计数器。shim 自身不应触碰它们。
 */
async function createShimRealm(source = fs.readFileSync(SHIM_PATH, 'utf8')) {
  const storage = makeStorage();
  const logs = [];
  const net = { fetch: 0, xhr: 0, ws: 0 };
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    localStorage: storage,
    location: makeLocation(),
    __testLogs: logs,
    fetch() {
      net.fetch += 1;
      throw new Error('real fetch forbidden');
    },
    XMLHttpRequest: class {
      constructor() {
        net.xhr += 1;
        throw new Error('real XMLHttpRequest forbidden');
      }
    },
    WebSocket: class {
      constructor() {
        net.ws += 1;
        throw new Error('real WebSocket forbidden');
      }
    },
  };
  const context = vm.createContext(sandbox);
  vm.runInContext('globalThis.window = globalThis; globalThis.self = globalThis;', context);
  const mod = new vm.SourceTextModule(source, { context, identifier: SHIM_PATH });
  await mod.link(() => {
    throw new Error('shim should not import any module');
  });
  await mod.evaluate();
  const ns = mod.namespace;
  const g = vm.runInContext('globalThis', context);
  const shim = ns.installShim({
    window: g,
    globalThis: g,
    localStorage: storage,
    location: makeLocation(),
    log: (...a) => logs.push(a.map((x) => (typeof x === 'string' ? x : String(x))).join(' ')),
  });
  return { context, sandbox, storage, logs, net, ns, shim, g };
}

function callOnce(fn) {
  const calls = [];
  fn((...args) => calls.push(args));
  return calls;
}

const REQUIRED_BL = [
  'getSystemInfoSync', 'getSystemInfo', 'getWindowInfo', 'getLaunchOptionsSync', 'setKeepScreenOn',
  'onShow', 'onHide', 'getUpdateManager', 'showModal', 'restartMiniProgram', 'exitMiniProgram',
  'navigateToMiniProgram', 'openCustomerServiceConversation', 'createGameClubButton', 'setClipboardData',
  'getClipboardData', 'reportScene', 'navigateToScene', 'checkScene', 'login', 'request',
  'setStorage', 'getStorage', 'getStorageSync', 'setStorageSync', 'removeStorageSync', 'checkSession',
  'getSetting', 'showToast', 'createRewardedVideoAd', 'shareAppMessage', 'showShareMenu',
  'onShareAppMessage', 'requestRecharge', 'requestSubscribeMessage', 'checkShortcut', 'addShortcut',
];
const REQUIRED_WX = ['getSystemInfoSync', 'loadSubpackage', 'onMemoryWarning', 'triggerGC', 'login'];
const REQUIRED_SQSDK = [
  'init', 'login', 'getCpParams', 'initSubscribe', 'createRole', 'enterGame', 'upgradeRole',
  'pay', 'dataReport', 'mediaReport', 'setShare', 'share', 'addShortcut', 'getGameClubData',
  'overGuideScene',
];
const REQUIRED_SQSUB = ['init', 'showSubscribe'];
const REQUIRED_SYSINFO = [
  'statusBarHeight', 'screenHeight', 'screenWidth', 'windowWidth', 'windowHeight',
  'platform', 'system', 'brand', 'model', 'SDKVersion', 'safeArea',
];

const FORBIDDEN_DOMAINS = [
  'https://pvt-api.8rn4u.com/h5verify/ptoken',
  'https://game-api.8rn4u.com/api/v1/h5/adverts/cp_params',
  'https://m-api.8rn4u.com/h5sdk/enter',
  'https://sdk-api.8rn4u.com/api/minigame-service/v1/engine_popup/trigger',
  'https://miniapp.bilibili.com/api/applet/pre/login',
  'https://app.biligame.com/mini-games/kefu/index.html?app_id=x',
  'https://mg-api.37.com.cn/selfTest/report/add',
  'https://ta.shan-yu-tech.com/sync_js',
  'https://hw-tashushu-data.37hwin.com/api/report',
  'https://cdn-dhxk.akbing.com/formal/bilibili/ver.json',
  'https://xk-cn-reg.akbing.com/serversV15',
  'https://line3-h5-mobile-api.biligame.com/game/center/h5/user/played/smallgame/report/v2',
];

const realm = await createShimRealm();
const { context, sandbox, logs, net, ns, shim } = realm;
const { bl, wx, SQSDK, SQSubscribeSDK } = shim;

group('模块加载与注入（vm 源文件）');
await check('磁盘 shim 以 ES module 在 vm 中加载成功且导出契约函数', () => {
  assert.equal(typeof ns.createShim, 'function');
  assert.equal(typeof ns.installShim, 'function');
  assert.equal(ns.createHostShim, ns.createShim);
  assert.equal(typeof ns.createShim, 'function');
  assert.equal(typeof ns.createHostShim, 'function');
});
await check('installShim 注入 window/globalThis 全部宿主全局', () => {
  for (const k of ['bl', 'wx', 'SQSDK', 'SQSubscribeSDK', 'isBilibili', 'bclfdayin', 'xknetprint', 'sdkObj']) {
    assert.ok(k in sandbox, `window 缺少 ${k}`);
  }
  assert.equal(sandbox.bl, shim.bl);
  assert.equal(sandbox.wx, shim.bl);
  assert.equal(sandbox.wx, sandbox.bl, 'wx 必须与 bl 同一对象');
  assert.equal(sandbox.SQSDK, SQSDK);
  assert.equal(sandbox.SQSubscribeSDK, SQSubscribeSDK);
  assert.equal(sandbox.isBilibili, true);
  assert.equal(typeof sandbox.bclfdayin, 'function');
  assert.equal(typeof sandbox.xknetprint, 'function');
  assert.equal(typeof sandbox.sdkObj, 'object');
  assert.equal(sandbox.__SQHostShim, shim);
  assert.ok(logs.some((l) => l.includes('[host-shim] installed')));
});
await check('方案 A SQSDK 保护：赋值为真实 37 SDK 对象会被忽略', () => {
  sandbox.SQSDK = { fakeReal37Sdk: true };
  assert.equal(sandbox.SQSDK, SQSDK);
  assert.equal(sandbox.__SQHostShim.SQSDK, SQSDK);
});

group('bl / wx 方法面');
await check('CONTRACTS §5 列出的 bl 方法全部存在', () => {
  const missing = REQUIRED_BL.filter((m) => typeof bl[m] !== 'function');
  assert.deepEqual(missing, []);
  return `${REQUIRED_BL.length} methods`;
});
await check('wx 兼容方法全部存在（且 wx===bl）', () => {
  assert.equal(wx, bl);
  const missing = REQUIRED_WX.filter((m) => typeof wx[m] !== 'function');
  assert.deepEqual(missing, []);
});
await check('wx.loadSubpackage / onMemoryWarning / triggerGC / login 本地回调', () => {
  let sub = null;
  const task = wx.loadSubpackage({ name: 'game', success: (r) => { sub = r; } });
  assert.equal(typeof task.onProgressUpdate, 'function');
  assert.ok(sub);
  assert.doesNotThrow(() => wx.onMemoryWarning(() => {}));
  let gc = null;
  wx.triggerGC({ success: (r) => { gc = r; } });
  assert.ok(gc);
  let login = null;
  wx.login({ success: (r) => { login = r; } });
  assert.equal(login.code, 0);
});

group('宿主回调 shape');
await check('getSystemInfoSync 必备字段齐全且类型正确', () => {
  const info = bl.getSystemInfoSync();
  for (const k of REQUIRED_SYSINFO) assert.ok(k in info, `缺少 ${k}`);
  for (const k of ['statusBarHeight', 'screenHeight', 'screenWidth', 'windowWidth', 'windowHeight']) {
    assert.equal(typeof info[k], 'number', `${k} 应为 number`);
    assert.ok(info[k] > 0, `${k} 应为正数`);
  }
  assert.equal(typeof info.safeArea.bottom, 'number');
  assert.equal(typeof info.platform, 'string');
  assert.equal(typeof info.SDKVersion, 'string');
  assert.ok(info.SDKVersion.localeCompare('3.99.4', undefined, { numeric: true }) >= 0);
});
await check('getWindowInfo / getSystemInfo / getLaunchOptionsSync shape', () => {
  const w = bl.getWindowInfo();
  assert.equal(typeof w.windowWidth, 'number');
  assert.equal(typeof w.windowHeight, 'number');
  assert.equal(typeof w.safeArea.bottom, 'number');
  let sysRes = null;
  bl.getSystemInfo({ success: (r) => { sysRes = r; } });
  assert.ok(sysRes && sysRes.screenHeight > 0);
  const launch = bl.getLaunchOptionsSync();
  assert.equal(typeof launch, 'object');
  assert.equal(typeof launch.query, 'object');
  assert.equal(typeof launch.scene, 'number');
});
await check('getUpdateManager.onCheckForUpdate + checkUpdate -> success({hasUpdate:false})', () => {
  const manager = bl.getUpdateManager();
  for (const m of ['onCheckForUpdate', 'checkUpdate', 'onUpdateReady', 'onUpdateFailed', 'applyUpdate']) {
    assert.equal(typeof manager[m], 'function', `缺少 ${m}`);
  }
  let checkCb = null;
  manager.onCheckForUpdate((r) => {
    checkCb = r;
  });
  let successRes = null;
  manager.checkUpdate({
    success: (r) => {
      successRes = r;
    },
  });
  assert.equal(checkCb.hasUpdate, false);
  assert.equal(successRes.hasUpdate, false);
  let applyOk = false;
  manager.applyUpdate({ success: () => { applyOk = true; } });
  assert.equal(applyOk, true);
});
await check('showModal 同步返回，不阻塞（success 立即收到 confirm:false/cancel:true）', () => {
  let got = null;
  let returned = false;
  bl.showModal({
    title: 't',
    content: 'c',
    success: (r) => {
      assert.equal(returned, false, '回调必须在 showModal 返回前同步触发（不等待用户）');
      got = r;
    },
  });
  returned = true;
  assert.ok(got);
  assert.equal(got.confirm, false);
  assert.equal(got.cancel, true);
});
await check('bl.login 本地成功 shape', () => {
  let res = null;
  let failed = false;
  bl.login({ success: (r) => { res = r; }, fail: () => { failed = true; } });
  assert.equal(failed, false);
  assert.equal(res.code, 0);
  assert.equal(res.data.uid, '100001');
  assert.equal(res.data.token, 'local-token-100001');
});
await check('reportScene / navigateToScene / checkScene 本地成功', () => {
  let report = null;
  bl.reportScene({ sceneId: 7, costTime: 350, success: (r) => { report = r; } });
  assert.ok(report);
  assert.equal(shim.__reports.length, 1);
  let nav = null;
  bl.navigateToScene({ scene: 'sidebar', success: (r) => { nav = r; } });
  assert.ok(nav);
  let check = null;
  bl.checkScene({ scene: 'sidebar', success: (r) => { check = r; } });
  assert.equal(check.isExist, false);
});

group('SQSDK / SQSubscribeSDK');
await check('SQSDK 契约方法与客户端用到的 40 个方法均为可调用', () => {
  for (const m of REQUIRED_SQSDK) assert.equal(typeof SQSDK[m], 'function', `SQSDK.${m} 不存在`);
  const bundle = fs.readFileSync(MAIN_BUNDLE_PATH, 'utf8');
  const used = [...new Set([...bundle.matchAll(/\bSQSDK\.([A-Za-z_$][\w$]*)/g)].map((m) => m[1]))];
  assert.ok(used.length >= 35, `主包中解析到 SQSDK 用法 ${used.length} 个，过少`);
  const bad = used.filter((m) => typeof SQSDK[m] !== 'function');
  assert.deepEqual(bad, [], `客户端用到但 shim 缺方法: ${bad.join(',')}`);
  assert.equal(SQSDK.__isLocalHostShim, true);
  return `${used.length} methods used by client`;
});
await check('SQSDK.login 回调 {uid,token,pid:"823",gid:"1023513",user:{uid},openid}', () => {
  let res = null;
  let failed = false;
  SQSDK.login({ pid: '823', gid: '1023513' }, (r) => { res = r; }, () => { failed = true; });
  assert.equal(failed, false);
  assert.deepEqual(JSON.parse(JSON.stringify(res)), {
    uid: '100001',
    token: 'local-token-100001',
    pid: '823',
    gid: '1023513',
    openid: 'open-100001',
    user: { uid: '100001' },
  });
});
await check('SQSDK.getCpParams -> {state:0,data:{region_id}}，init 成功', () => {
  let cp = null;
  let init = null;
  SQSDK.getCpParams({ pid: '823', gid: '1023513' }, (r) => { cp = r; });
  SQSDK.init({ gid: '1023513', appkey: '' }, (r) => { init = r; }, () => {
    throw new Error('init 不应失败');
  });
  assert.equal(cp.state, 0);
  assert.ok(cp.data && 'region_id' in cp.data);
  assert.equal(init.state, 0);
});
await check('SQSDK 其余方法/缺失方法容忍无回调并回调成功', () => {
  assert.doesNotThrow(() => SQSDK.createRole({ dsid: 1 }));
  assert.doesNotThrow(() => SQSDK.pay({ doid: 'local' }));
  assert.doesNotThrow(() => SQSDK.setShare({ title: 'local' }));
  for (const m of ['initSubscribe', 'createRole', 'enterGame', 'upgradeRole', 'pay', 'dataReport', 'mediaReport', 'setShare', 'share', 'addShortcut', 'getGameClubData']) {
    const calls = callOnce((cb) => SQSDK[m]({ probe: m }, cb, () => {
      throw new Error(`${m} 不应失败`);
    }));
    assert.equal(calls.length, 1, `${m} 应回调一次`);
    assert.equal(calls[0][0].state, 0, `${m} state`);
  }
  const missing = callOnce((cb) => SQSDK.someFutureMethod({}, cb));
  assert.equal(missing.length, 1);
  assert.equal(missing[0][0].state, 0);
});
await check('SQSubscribeSDK.init/showSubscribe 回调 code:0', () => {
  let init = null;
  let show = null;
  SQSubscribeSDK.init({ tmplIds: ['local'] }, (r) => { init = r; });
  SQSubscribeSDK.showSubscribe({ tmplIds: ['local'] }, (r) => { show = r; });
  assert.equal(init.code, 0);
  assert.equal(show.code, 0);
  const missing = callOnce((cb) => SQSubscribeSDK.checkUserSubscribe({}, cb));
  assert.equal(missing[0][0].code, 0);
});
await check('本地存储同步/异步可用', () => {
  bl.setStorageSync('obj', { a: 1 });
  assert.deepEqual(JSON.parse(JSON.stringify(bl.getStorageSync('obj'))), { a: 1 });
  assert.equal(bl.getStorageSync('absent'), '');
  bl.setStorage({ key: 'n', data: 42, success() {} });
  let got = null;
  bl.getStorage({ key: 'n', success: (r) => { got = r; } });
  assert.equal(got.data, 42);
  bl.removeStorageSync('n');
  assert.equal(bl.getStorageSync('n'), '');
});

group('无外发 / bl.request');
await check('shim 源码（去注释）不含真实网络 API / 模块导入', () => {
  const source = fs.readFileSync(SHIM_PATH, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/.*$/gm, '$1 ');
  const bad = [];
  for (const re of [/\bfetch\s*\(/, /new\s+XMLHttpRequest\b/, /XMLHttpRequest\s*\(/, /new\s+WebSocket\b/, /\bWebSocket\s*\(/, /http\.request\s*\(/, /https\.request\s*\(/, /net\.connect\s*\(/, /\bfrom\s+['"]node:/, /\brequire\s*\(/]) {
    if (re.test(source)) bad.push(String(re));
  }
  assert.deepEqual(bad, [], `shim 含真实网络/导入迹象: ${bad.join(', ')}`);
});
await check('bl.request 对 8rn4u/bilibili/biligame/37.com.cn/shanyu/37hwin/akbing 全部本地 success', () => {
  const urls = [...new Set([
    ...FORBIDDEN_DOMAINS,
    ...Object.values(JSON.parse(fs.readFileSync(SDK_MAP_PATH, 'utf8'))),
  ])];
  const expectedCats = {
    '8rn4u.com': '37', '37.com.cn': '37', '37mobile.com': '37', 'bilibili.com': 'bilibili',
    'biligame.com': 'biligame', 'shanyu': 'analytics', '37hwin': 'analytics', 'akbing.com': 'game',
  };
  const before = shim.__requests.length;
  for (const url of urls) {
    let success = null;
    let failed = false;
    let completed = 0;
    const task = bl.request({
      url,
      method: 'POST',
      data: { probe: 1 },
      success: (r) => { success = r; },
      fail: () => { failed = true; },
      complete: () => { completed += 1; },
    });
    assert.equal(typeof task.abort, 'function');
    assert.equal(failed, false, `${url} 不应 fail`);
    assert.ok(success, `${url} 应 success`);
    assert.equal(success.statusCode, 200, `${url} statusCode`);
    assert.equal(success.data.state, 0, `${url} data.state`);
    assert.equal(completed, 1, `${url} complete`);
  }
  assert.equal(shim.__requests.length - before, urls.length);
  for (const [host, cat] of Object.entries(expectedCats)) {
    const hit = shim.__requests.find((r) => r.url.includes(host) && !r.url.includes('127.0.0.1'));
    if (hit) assert.equal(hit.category, cat, `${host} 分类`);
  }
  assert.ok(shim.__requests.some((r) => r.url.includes('8rn4u.com')));
  assert.ok(shim.__requests.some((r) => r.url.includes('cdn-dhxk.akbing.com')));
  assert.equal(net.fetch + net.xhr + net.ws, 0, '所有 bl.request 不得触发任何网络');
  return `${urls.length} URLs, networkSpyCalls=${net.fetch + net.xhr + net.ws}`;
});

group('真实 gamebridge.js（vm，require 拦截 37sdk）');
await check('顶层加载不报错，window.SQSDK 为本地，JSON.parse("")===null，sdkObj 存在', async () => {
  const gamebridgeSource = fs.readFileSync(GAMEBRIDGE_PATH, 'utf8');
  const storage = makeStorage();
  const net2 = { fetch: 0, xhr: 0, ws: 0 };
  let requireCalls = 0;
  let requiredId = '';
  let sdkForRequire = null;
  const ctx = vm.createContext({
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    queueMicrotask,
    localStorage: storage,
    location: makeLocation(),
    fetch() { net2.fetch += 1; throw new Error('real fetch forbidden'); },
    XMLHttpRequest: class { constructor() { net2.xhr += 1; throw new Error('real XHR forbidden'); } },
    WebSocket: class { constructor() { net2.ws += 1; throw new Error('real WS forbidden'); } },
    require(id) {
      requireCalls += 1;
      requiredId = String(id);
      assert.match(requiredId, /37sdk\/sdk-MIX-BL-4\.6\.9/);
      // 方案 A：拦截真实 37 SDK，返回 host-shim 的本地 SQSDK
      assert.ok(sdkForRequire, 'require 时尚未安装本地 SQSDK');
      return sdkForRequire;
    },
  });
  vm.runInContext('globalThis.window = globalThis; globalThis.self = globalThis;', ctx);
  const mod = new vm.SourceTextModule(shimSourceForReuse(), { context: ctx, identifier: SHIM_PATH + '#gamebridge' });
  await mod.link(() => { throw new Error('shim should not import'); });
  await mod.evaluate();
  const ns2 = mod.namespace;
  const g = vm.runInContext('globalThis', ctx);
  const shim2 = ns2.installShim({
    window: g, globalThis: g, localStorage: storage, location: makeLocation(),
    log: () => {}, installGlobalThis: false,
  });
  sdkForRequire = shim2.SQSDK;
  // installGlobalThis:false 是为了不覆盖本进程 globalThis；context 内 window 已安装。
  assert.equal(vm.runInContext('window.SQSDK', ctx), shim2.SQSDK);

  const script = new vm.Script(gamebridgeSource, { filename: GAMEBRIDGE_PATH });
  script.runInContext(ctx);
  assert.equal(requireCalls, 1);
  assert.equal(vm.runInContext('window.SQSDK', ctx), shim2.SQSDK);
  assert.equal(vm.runInContext('typeof globalThis.sdkObj', ctx), 'object');
  assert.ok(vm.runInContext('globalThis.sdkObj', ctx));
  assert.equal(vm.runInContext('typeof globalThis.sdkObj.checkUpdate', ctx), 'function');
  assert.equal(vm.runInContext("JSON.parse('')", ctx), null);
  assert.equal(vm.runInContext("JSON.parse('   ')", ctx), null);
  assert.equal(vm.runInContext("JSON.parse('{\"a\":1}').a", ctx), 1);
  assert.equal(vm.runInContext('globalThis.bl === globalThis.wx', ctx), true);
  assert.equal(vm.runInContext('globalThis.isBilibili', ctx), true);
  assert.equal(vm.runInContext('globalThis.xkWaitLogin', ctx), true);

  // 走 gamebridge 内联 sdkObj 触发若干 bl 调用（全部本地）
  vm.runInContext('globalThis.bilireportVer = function() {};', ctx);
  assert.doesNotThrow(() => vm.runInContext('sdkObj.checkUpdate()', ctx));
  assert.equal(vm.runInContext('globalThis.bilihasUpdate', ctx), false);
  assert.doesNotThrow(() => vm.runInContext('sdkObj.entgame()', ctx));
  assert.ok(shim2.__reports.length >= 1);
  const club = vm.runInContext('sdkObj.createClubBtn()', ctx);
  assert.equal(typeof club.show, 'function');
  assert.doesNotThrow(() => vm.runInContext("sdkObj.clipboard('vm-clip')", ctx));
  assert.doesNotThrow(() => vm.runInContext("sdkObj.inService({})", ctx));
  const dev = vm.runInContext('sdkObj.getDevInfo()', ctx);
  assert.equal(typeof dev.launchInfo.query, 'object');
  const reqRes = vm.runInContext(
    "(function(){ let out=null; bl.request({url:'https://pvt-api.8rn4u.com/h5verify/ptoken', success:function(r){out=r}}); return out; })()",
    ctx
  );
  assert.equal(reqRes.statusCode, 200);
  assert.equal(net2.fetch + net2.xhr + net2.ws, 0, 'gamebridge 顶层/回调不得触发网络');
  // 赋值真实 37 SDK 对象仍被保护
  vm.runInContext('window.SQSDK = { fakeRealSdk: true };', ctx);
  assert.equal(vm.runInContext('window.SQSDK', ctx), shim2.SQSDK);
  return `requireCalls=${requireCalls}, networkSpyCalls=0`;
});

function shimSourceForReuse() {
  return fs.readFileSync(SHIM_PATH, 'utf8');
}

group('汇总');
const failed = results.filter((r) => !r.ok);
const passed = results.filter((r) => r.ok);
console.log(`\nRESULT: PASS ${passed.length} / FAIL ${failed.length} (total ${results.length})`);
for (const f of failed) {
  console.log(`FAILED: [${f.group}] ${f.name}\n${f.detail}`);
}
// 机器可读结果，便于报告引用
fs.writeFileSync(
  path.join(HERE, 'shim-verify-result.json'),
  JSON.stringify({ generatedAt: new Date().toISOString(), pass: passed.length, fail: failed.length, results }, null, 2)
);
process.exit(failed.length ? 1 : 0);
