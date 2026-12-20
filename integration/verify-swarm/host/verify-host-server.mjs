#!/usr/bin/env node
// verifier-host 端到端验证：
//   1) 起 private-server（随机本地端口）与 local-host/server.js（随机本地端口）；
//   2) 验证 local-host 页面/静态/shim 注入/settings 重写/本地 API 反代/外网阻断；
//   3) 在 vm 中加载真实 /shim/index.js + /web/preload.js，验证 URL 重写与宿主注入；
//   4) 用最小协议客户端走完整 登录->建角/选角->进主城 链路（非浏览器）。
// 运行：node integration/verify-swarm/host/verify-host-server.mjs
import fs from 'node:fs';
import os from 'node:os';
import net from 'node:net';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { runMinimalClient } from './minimal-client.mjs';

const SELF = fileURLToPath(import.meta.url);
if (typeof vm.SourceTextModule !== 'function') {
  const r = spawnSync(process.execPath, ['--experimental-vm-modules', '--no-warnings', SELF, ...process.argv.slice(2)], {
    stdio: 'inherit',
  });
  process.exit(r.status === null ? 1 : r.status);
}

const HERE = path.dirname(SELF);
const ROOT = path.resolve(HERE, '../../..');
const HOST_ROOT = path.join(ROOT, 'local-host');
const SERVER_ROOT = path.join(ROOT, 'private-server');
const XK_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(ROOT, '..'));
const RUN_LOGS = path.join(HERE, 'run-logs');
const RESULT_JSON = path.join(HERE, 'host-server-verify-result.json');
const SERI_KEY = 't63m28VK1kypccnnD43qwYb2m';

const results = [];
function pass(name, detail = '') {
  results.push({ name, ok: true, detail });
  console.log(`[PASS] ${name}${detail ? ' :: ' + detail : ''}`);
}
function fail(name, detail = '') {
  results.push({ name, ok: false, detail });
  console.log(`[FAIL] ${name}${detail ? ' :: ' + detail : ''}`);
}
function note(name, detail = '') {
  results.push({ name, ok: true, note: true, detail });
  console.log(`[NOTE] ${name}${detail ? ' :: ' + detail : ''}`);
}
async function check(name, fn) {
  try {
    const detail = await fn();
    pass(name, detail ?? '');
  } catch (e) {
    fail(name, e && e.stack ? e.stack : String(e));
  }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function makeStorage() {
  const m = new Map();
  return {
    get length() {
      return m.size;
    },
    getItem: (k) => (m.has(String(k)) ? m.get(String(k)) : null),
    setItem: (k, v) => m.set(String(k), String(v)),
    removeItem: (k) => m.delete(String(k)),
    clear: () => m.clear(),
    key: (i) => [...m.keys()][i] ?? null,
  };
}
function makeLocation(origin) {
  const u = new URL(origin + '/');
  return {
    href: u.href, origin: u.origin, protocol: u.protocol, host: u.host,
    hostname: u.hostname, port: u.port, pathname: '/', search: '', hash: '',
  };
}
function md5(s) {
  return crypto.createHash('md5').update(String(s), 'utf8').digest('hex');
}

async function freePort(used = new Set()) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const port = await new Promise((resolve, reject) => {
      const srv = net.createServer();
      srv.unref();
      srv.on('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const p = srv.address().port;
        srv.close(() => resolve(p));
      });
    });
    if (!used.has(port)) {
      used.add(port);
      return port;
    }
  }
  throw new Error('unable to allocate a free port');
}

function startNode(args, logName) {
  const logPath = path.join(RUN_LOGS, logName);
  const out = fs.openSync(logPath, 'w');
  const child = spawn(process.execPath, args, { cwd: ROOT, stdio: ['ignore', out, out] });
  child.__logPath = logPath;
  child.__outFd = out;
  child.__logs = '';
  child.on('exit', () => {
    try { fs.closeSync(out); } catch {}
  });
  return child;
}

async function waitHealth(url, child, label, timeoutMs = 20000) {
  const start = Date.now();
  let lastErr = '';
  while (Date.now() - start < timeoutMs) {
    if (child.exitCode !== null) throw new Error(`${label} exited with code ${child.exitCode}`);
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(1500) });
      if (r.ok) return await r.json();
      lastErr = `status ${r.status}`;
    } catch (e) {
      lastErr = e.message;
    }
    await sleep(200);
  }
  throw new Error(`${label} not ready after ${timeoutMs}ms: ${lastErr}`);
}

function killTree(child) {
  if (!child || child.exitCode !== null) return Promise.resolve();
  try { child.kill('SIGTERM'); } catch {}
  return new Promise((resolve) => {
    const t = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      resolve();
    }, 2500);
    child.once('exit', () => { clearTimeout(t); resolve(); });
  });
}

function attachLogCollector(child, label) {
  // 日志已经重定向到文件；同时保存一份结尾用于失败诊断。
  child.__readLogTail = () => {
    try {
      const text = fs.readFileSync(child.__logPath, 'utf8');
      child.__logs = text;
      return text.split('\n').slice(-60).join('\n');
    } catch {
      return '';
    }
  };
  return child;
}

/** 在 vm 中加载 /shim/index.js，再加载 /web/preload.js，测试浏览器适配层。 */
async function verifyPreloadInVm({ hostOrigin, shimSource, preloadSource }) {
  const netSpy = { fetchCalls: [], xhrOpens: [], wsUrls: [] };
  const storage = makeStorage();
  const fakeCanvas = { width: 0, height: 0, addEventListener() {}, getContext() { return null; } };
  function FakeXHR() {}
  FakeXHR.prototype.open = function open(method, url, async) {
    netSpy.xhrOpens.push(String(url));
    this.method = method;
    this.url = url;
    this.async = async;
    this.__opened = true;
  };
  FakeXHR.prototype.send = function send() {};
  function FakeWS(url) {
    netSpy.wsUrls.push(String(url));
    this.url = url;
  }
  FakeWS.prototype.addEventListener = function addEventListener() {};
  FakeWS.prototype.close = function close() {};
  for (const [k, v] of Object.entries({ CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 })) FakeWS[k] = v;
  function FakeFetch(input) {
    netSpy.fetchCalls.push(String(input));
    return Promise.resolve({ ok: true, status: 200, arrayBuffer: async () => new ArrayBuffer(0) });
  }
  const sandbox = {
    console: { log() {}, warn() {}, error() {}, info() {}, debug() {} },
    setTimeout, clearTimeout, setInterval, clearInterval, queueMicrotask,
    localStorage: storage,
    location: makeLocation(hostOrigin),
    screen: { width: 0, height: 0 },
    innerWidth: 720,
    innerHeight: 1280,
    devicePixelRatio: 2,
    document: {
      getElementById(id) { return id === 'GameCanvas' ? fakeCanvas : null; },
      createElement() { return { style: {}, addEventListener() {}, getContext() { return null; } }; },
      head: { appendChild() {} },
      fonts: { add() {} },
      body: { classList: { add() {} } },
    },
    navigator: {},
    fetch: FakeFetch,
    XMLHttpRequest: FakeXHR,
    WebSocket: FakeWS,
    URL,
    URLSearchParams,
    atob: globalThis.atob,
    btoa: globalThis.btoa,
    Blob: globalThis.Blob,
    TextEncoder,
    TextDecoder,
    performance: { now: () => 0 },
    addEventListener() {},
    removeEventListener() {},
    Image: function Image() {},
    Audio: function Audio() {},
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext('globalThis.window = globalThis; globalThis.self = globalThis;', ctx);
  const mod = new vm.SourceTextModule(shimSource, { context: ctx, identifier: path.join(HOST_ROOT, 'shim', 'index.js') });
  await mod.link(() => { throw new Error('shim must not import modules'); });
  await mod.evaluate();
  const g = vm.runInContext('globalThis', ctx);
  const shim = mod.namespace.installShim({
    window: g,
    globalThis: g,
    localStorage: storage,
    location: makeLocation(hostOrigin),
    log: () => {},
    installGlobalThis: false,
  });
  vm.runInContext(preloadSource, ctx, { filename: path.join(HOST_ROOT, 'web', 'preload.js') });

  const rewrite = (u) => vm.runInContext(`__xkRewriteUrl(${JSON.stringify(u)})`, ctx);
  const cdnRewrite = rewrite('https://cdn-dhxk.akbing.com/formal/bilibili/ver.json');
  const regRewrite = rewrite('https://xk-cn-reg.akbing.com/serversV15?x=1');
  const blockedRewrite = rewrite('https://pvt-api.8rn4u.com/h5verify/ptoken');

  // XHR open 重写
  vm.runInContext(
    "var __xhr = new window.XMLHttpRequest(); __xhr.open('POST','https://xk-cn-reg.akbing.com/serversV15?x=1',true);",
    ctx
  );
  // fetch 重写
  await vm.runInContext("window.fetch('https://pvt-api.8rn4u.com/h5verify/ptoken')", ctx);
  // WebSocket 重写（akbing -> 本地 9001；未知外网 -> 透传）
  vm.runInContext("new window.WebSocket('wss://xk-cn-websocket.akbing.com/xkminirelease_1')", ctx);
  vm.runInContext("new window.WebSocket('wss://pvt-api.8rn4u.com/x')", ctx);
  const sysInfo = vm.runInContext('window.bl.getSystemInfoSync()', ctx);
  const wxIsBl = vm.runInContext('window.wx === window.bl', ctx);
  const sqsdkIsLocal = vm.runInContext('window.SQSDK === window.__SQHostShim.SQSDK', ctx);
  let subpackageOk = false;
  await new Promise((resolve) => {
    vm.runInContext(
      "window.bl.loadSubpackage({name:'game', success:function(){ globalThis.__subpkgOk = true; }});",
      ctx
    );
    setTimeout(() => {
      subpackageOk = vm.runInContext('globalThis.__subpkgOk === true', ctx);
      resolve();
    }, 30);
  });

  return {
    shim,
    rewrite: { cdnRewrite, regRewrite, blockedRewrite },
    xhrOpens: netSpy.xhrOpens,
    fetchCalls: netSpy.fetchCalls,
    wsUrls: netSpy.wsUrls,
    sysInfo: { windowWidth: sysInfo.windowWidth, windowHeight: sysInfo.windowHeight, statusBarHeight: sysInfo.statusBarHeight },
    wxIsBl,
    sqsdkIsLocal,
    subpackageOk,
  };
}

// ---------------------------------------------------------------------------
fs.mkdirSync(RUN_LOGS, { recursive: true });
const usedPorts = new Set();
const httpPort = await freePort(usedPorts);
const wsPort = await freePort(usedPorts);
const hostPort = await freePort(usedPorts);
const tmpData = path.join(HERE, `.tmp-data-${process.pid}`);
fs.mkdirSync(tmpData, { recursive: true });
const hostOrigin = `http://127.0.0.1:${hostPort}`;

let serverProc = null;
let hostProc = null;
let startedAt = new Date().toISOString();

try {
  console.log(`ports: private-server http=${httpPort} ws=${wsPort}; local-host=${hostPort}`);
  serverProc = attachLogCollector(startNode(
    [
      path.join(SERVER_ROOT, 'src', 'main.js'),
      '--http-port', String(httpPort),
      '--ws-port', String(wsPort),
      '--data-dir', tmpData,
      '--host', '127.0.0.1',
    ],
    `private-server-${process.pid}.log`
  ), 'private-server');
  hostProc = attachLogCollector(startNode(
    [
      path.join(HOST_ROOT, 'server.js'),
      '--port', String(hostPort),
      '--host', '127.0.0.1',
      '--backend', `http://127.0.0.1:${httpPort}`,
      '--root', XK_ROOT,
    ],
    `local-host-${process.pid}.log`
  ), 'local-host');

  const serverHealth = await waitHealth(`http://127.0.0.1:${httpPort}/health`, serverProc, 'private-server');
  const hostHealth = await waitHealth(`${hostOrigin}/health`, hostProc, 'local-host');
  pass('private-server 启动并健康', JSON.stringify({ http: serverHealth.http, wsPort: serverHealth.wsPort }));
  pass('local-host/server.js 启动并健康', JSON.stringify({ port: hostHealth.port, backendHealth: hostHealth.backendHealth }));

  // 首页 / 脚本 / shim
  let html = '';
  await check('GET / 返回启动壳页面且无外部 script/link 引用', async () => {
    const r = await fetch(hostOrigin + '/');
    html = await r.text();
    const ctype = r.headers.get('content-type') || '';
    if (r.status !== 200) throw new Error(`status ${r.status}`);
    if (!/text\/html/.test(ctype)) throw new Error(`content-type ${ctype}`);
    if (!/id="GameCanvas"/.test(html)) throw new Error('缺少 GameCanvas');
    if (/<script[^>]+src=["']https?:\/\//i.test(html)) throw new Error('存在外链 script');
    if (/<link[^>]+href=["']https?:\/\//i.test(html)) throw new Error('存在外链 link');
    const urls = html.match(/https?:\/\/[A-Za-z0-9._:/?=&%+-]+/g) || [];
    if (urls.length) throw new Error(`页面含外部 URL: ${urls.join(',')}`);
    return `${html.length} bytes`;
  });

  let mainJs = '';
  await check('GET /web/main.js 通过 import /shim/index.js + installShim 注入宿主', async () => {
    const r = await fetch(hostOrigin + '/web/main.js');
    mainJs = await r.text();
    if (r.status !== 200) throw new Error(`status ${r.status}`);
    if (!/import\('\/shim\/index\.js'\)/.test(mainJs)) throw new Error('未 import /shim/index.js');
    if (!/installShim\(/.test(mainJs)) throw new Error('未调用 installShim');
    if (/https?:\/\//.test(mainJs.replace(/\/\/[^\n]*/g, ''))) throw new Error('main.js 含外部 URL');
    return `${mainJs.length} bytes`;
  });

  const shimSource = fs.readFileSync(path.join(HOST_ROOT, 'shim', 'index.js'), 'utf8');
  let servedShim = '';
  await check('GET /shim/index.js 与磁盘实现一致且被页面注入链引用', async () => {
    const r = await fetch(hostOrigin + '/shim/index.js');
    servedShim = await r.text();
    if (r.status !== 200) throw new Error(`status ${r.status}`);
    if (servedShim !== shimSource) throw new Error('served content differs from local-host/shim/index.js');
    if (!/installShim/.test(servedShim)) throw new Error('shim 未导出 installShim');
    return `${servedShim.length} bytes`;
  });

  const preloadSource = fs.readFileSync(path.join(HOST_ROOT, 'web', 'preload.js'), 'utf8');
  await check('GET /web/preload.js 可加载且包含 URL 重写/外网阻断', async () => {
    const r = await fetch(hostOrigin + '/web/preload.js');
    const text = await r.text();
    if (r.status !== 200) throw new Error(`status ${r.status}`);
    if (text !== preloadSource) throw new Error('served content differs');
    if (!/__blocked\?u=/.test(text)) throw new Error('缺少 /__blocked 阻断');
    if (/https?:\/\/[^\s'"]+\.(?:js|png|jpg|zip)/.test(text.replace(/\/\/[^\n]*/g, ''))) {
      throw new Error('preload 含未被重写的外部资源 URL');
    }
    return `${text.length} bytes`;
  });

  await check('GET /web/require.js /boot.js 静态可取', async () => {
    for (const p of ['/web/require.js', '/web/boot.js']) {
      const r = await fetch(hostOrigin + p);
      if (r.status !== 200) throw new Error(`${p} status ${r.status}`);
    }
  });

  // 静态资源
  await check('静态：ver.json 与磁盘逐字节一致且 chkVer 为空', async () => {
    const r = await fetch(hostOrigin + '/formal/bilibili/ver.json');
    const text = await r.text();
    const disk = fs.readFileSync(path.join(XK_ROOT, 'server_root', 'ver.json'), 'utf8');
    if (text !== disk) throw new Error('ver.json differs');
    const j = JSON.parse(text);
    if (j.chkVer !== '') throw new Error(`chkVer=${JSON.stringify(j.chkVer)}`);
    return text.trim();
  });
  await check('静态：config/<name>.bin、remote、external 图片可取', async () => {
    const cfg = 'a4c5hieve_cfg.bin';
    let r = await fetch(`${hostOrigin}/formal/bilibili/config/${cfg}`);
    if (r.status !== 200) throw new Error(`config status ${r.status}`);
    const cfgBytes = Buffer.from(await r.arrayBuffer());
    const cfgDisk = fs.readFileSync(path.join(XK_ROOT, 'server_root', 'config', cfg));
    if (!cfgBytes.equals(cfgDisk)) throw new Error('config bytes differ');
    r = await fetch(`${hostOrigin}/formal/bilibili/remote/main/config.71f58.json`);
    if (r.status !== 200) throw new Error(`remote status ${r.status}`);
    const remoteText = await r.text();
    if (remoteText !== fs.readFileSync(path.join(XK_ROOT, 'remote', 'main', 'config.71f58.json'), 'utf8')) {
      throw new Error('remote bytes differ');
    }
    r = await fetch(`${hostOrigin}/formal/newwxxk/xkclubimg.png`);
    if (r.status !== 200) throw new Error(`external image status ${r.status}`);
    return `config=${cfgBytes.length}B`;
  });
  await check('settings.ad377.json 的 server 被改写为本机 origin', async () => {
    const r = await fetch(`${hostOrigin}/app/src/settings.ad377.json`);
    if (r.status !== 200) throw new Error(`status ${r.status}`);
    const j = await r.json();
    if (j.server !== `${hostOrigin}/formal/bilibili/`) throw new Error(`server=${j.server}`);
    return j.server;
  });
  await check('app/gamebridge.js 与原始客户端一致（未被本地壳修改）', async () => {
    const r = await fetch(hostOrigin + '/app/gamebridge.js');
    const text = await r.text();
    const disk = fs.readFileSync(path.join(XK_ROOT, 'app', 'gamebridge.js'), 'utf8');
    if (text !== disk) throw new Error('gamebridge differs');
    return `${text.length} bytes`;
  });

  // 本地 API 反代 / 阻断
  const hostHealth2 = await (await fetch(`${hostOrigin}/health`)).json();
  await check('local-host /health 反代到 private-server', () => {
    if (hostHealth2.backendHealth !== 200) throw new Error(`backendHealth=${hostHealth2.backendHealth}`);
    return JSON.stringify({ backendHealth: hostHealth2.backendHealth, backend: hostHealth2.backend });
  });

  const channel = '1023513_823';
  const account = '100001';
  const dateTime = String(Date.now());
  const sign = md5(channel + dateTime + account + SERI_KEY);
  let dsFound = null;
  await check('签名 POST /api/serversV15 经 local-host 反代成功，返回本地 WS 服务器', async () => {
    const r = await fetch(`${hostOrigin}/api/serversV15`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel, account, ext: '', date_time: dateTime, sign, tdchannel: '' }),
    });
    if (r.status !== 200) throw new Error(`status ${r.status}`);
    const j = await r.json();
    dsFound = j?.data?.ds?.[0];
    if (!dsFound) throw new Error('缺少 ds[0]');
    if (dsFound.h !== '127.0.0.1') throw new Error(`h=${dsFound.h}`);
    if (Number(dsFound.port) !== wsPort) throw new Error(`port=${dsFound.port} expected ${wsPort}`);
    if (dsFound.isWss !== false) throw new Error('isWss 应为 false');
    if (dsFound.state !== 0) throw new Error(`state=${dsFound.state}`);
    if (j.data.wss !== false) throw new Error('wss 应为 false');
    return JSON.stringify(dsFound);
  });
  await check('GET /api/ip/addr + POST /api/notices 成功（签名校验）', async () => {
    let r = await fetch(`${hostOrigin}/api/ip/addr?date_time=${encodeURIComponent(dateTime)}&sign=${md5(dateTime + SERI_KEY)}`);
    if (r.status !== 200) throw new Error(`ip/addr status ${r.status}`);
    const ip = await r.json();
    if (ip?.data?.country_name !== 'CN') throw new Error('ip/addr shape');
    r = await fetch(`${hostOrigin}/api/notices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ date_time: dateTime, channel, lang: 'cn', account, sid: 1, pf: channel, sign }),
    });
    if (r.status !== 200) throw new Error(`notices status ${r.status}`);
    const n = await r.json();
    if (!Array.isArray(n.data)) throw new Error('notices shape');
    return 'ip/addr + notices ok';
  });
  await check('错误签名返回 400', async () => {
    const r = await fetch(`${hostOrigin}/api/serversV15`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ channel, account, date_time: dateTime, sign: '0'.repeat(32) }),
    });
    if (r.status !== 400) throw new Error(`status ${r.status}`);
    return '400 bad sign';
  });
  await check('/__blocked 外部请求阻断端点返回 502 且不访问外网', async () => {
    const r = await fetch(`${hostOrigin}/__blocked?u=${encodeURIComponent('https://example.com/x')}`);
    if (r.status !== 502) throw new Error(`status ${r.status}`);
    const j = await r.json();
    if (j.error !== 'blocked_external_request') throw new Error('unexpected body');
    return '502 blocked';
  });

  // 浏览器适配层 vm 测试
  let preloadResult = null;
  await check('vm 加载 /shim/index.js + /web/preload.js：注入、XHR/fetch 重写、WebSocket、交互回调', async () => {
    preloadResult = await verifyPreloadInVm({ hostOrigin, shimSource, preloadSource });
    const { rewrite, wsUrls } = preloadResult;
    if (rewrite.cdnRewrite !== `${hostOrigin}/formal/bilibili/ver.json`) {
      throw new Error(`cdn rewrite=${rewrite.cdnRewrite}`);
    }
    if (rewrite.regRewrite !== `${hostOrigin}/api/serversV15?x=1`) {
      throw new Error(`reg rewrite=${rewrite.regRewrite}`);
    }
    if (!rewrite.blockedRewrite.startsWith(`${hostOrigin}/__blocked?u=`)) {
      throw new Error(`blocked rewrite=${rewrite.blockedRewrite}`);
    }
    const xhr = preloadResult.xhrOpens.at(-1) || '';
    if (xhr !== `${hostOrigin}/api/serversV15?x=1`) throw new Error(`xhr open=${xhr}`);
    const fetchUrl = preloadResult.fetchCalls.at(-1) || '';
    if (!fetchUrl.startsWith(`${hostOrigin}/__blocked?u=`)) throw new Error(`fetch url=${fetchUrl}`);
    if (!wsUrls[0] || !wsUrls[0].startsWith('ws://127.0.0.1:9001/')) throw new Error(`akbing ws rewrite=${wsUrls[0]}`);
    if (wsUrls[1] !== 'wss://pvt-api.8rn4u.com/x') throw new Error(`external ws not passed through: ${wsUrls[1]}`);
    if (preloadResult.sysInfo.windowWidth !== 720) throw new Error(`sysInfo.windowWidth=${preloadResult.sysInfo.windowWidth}`);
    if (!preloadResult.wxIsBl) throw new Error('wx !== bl');
    if (!preloadResult.sqsdkIsLocal) throw new Error('SQSDK 不是本地 shim');
    if (!preloadResult.subpackageOk) throw new Error('bl.loadSubpackage 未成功回调');
    return JSON.stringify({
      cdnRewrite: rewrite.cdnRewrite,
      regRewrite: rewrite.regRewrite,
      blockedRewrite: rewrite.blockedRewrite,
      wsUrls,
      xhr: preloadResult.xhrOpens.length,
      fetch: preloadResult.fetchCalls.length,
      subpackageOk: preloadResult.subpackageOk,
    });
  });

  // 最小客户端（登录 -> 选角/建角 -> 进主城首轮）
  let clientEvidence = null;
  await check('最小协议客户端：本地登录→角色→进入游戏（10000/10004/11716/10005/10003）', async () => {
    clientEvidence = await runMinimalClient({ httpBase: hostOrigin, log: (s) => console.log(s) });
    if (!clientEvidence.ok) throw new Error('minimal client not ok');
    return JSON.stringify({
      ws: clientEvidence.ws,
      login: clientEvidence.login,
      createPlayer: clientEvidence.createPlayer,
      rename: clientEvidence.rename,
      enterPlayer: clientEvidence.enterPlayer,
      enterGame: clientEvidence.enterGame,
    });
  });

  // 运行时环境 + spike 报告状态
  await check('local-host 运行日志无异常栈（启动阶段）', async () => {
    const hostLog = hostProc.__readLogTail();
    const serverLog = serverProc.__readLogTail();
    const hostErrors = hostLog.split('\n').filter((l) => /handler error|BOOT FAILED|uncaught|fatal/i.test(l));
    const serverErrors = serverLog.split('\n').filter((l) => /\[fatal\]|uncaught|handler error/i.test(l));
    if (hostErrors.length || serverErrors.length) {
      throw new Error(`hostErrors=${JSON.stringify(hostErrors)} serverErrors=${JSON.stringify(serverErrors)}`);
    }
    return `local-host log ${hostLog.split('\n').length} lines, private-server log ${serverLog.split('\n').length} lines`;
  });

  const spikeDir = path.join(HOST_ROOT, 'spike');
  const spikeFiles = fs.existsSync(spikeDir) ? fs.readdirSync(spikeDir) : [];
  const spikeReport = path.join(spikeDir, 'REPORT.md');
  if (fs.existsSync(spikeReport) && fs.statSync(spikeReport).size > 0) {
    note('local-host/spike/REPORT.md 存在', `${fs.statSync(spikeReport).size} bytes`);
  } else {
    note('local-host/spike/REPORT.md 未就绪', `spike 目录文件: ${spikeFiles.join(',') || '(empty)'}`);
  }
  const browserCandidates = [
    path.join(HOST_ROOT, 'node_modules', 'playwright'),
    path.join(HOST_ROOT, 'node_modules', 'playwright-core'),
    process.env.XK_PLAYWRIGHT || 'playwright-core',
    process.env.XK_CHROME || '',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome',
  ].filter((p) => fs.existsSync(p));
  const pwCache = path.join(os.homedir(), '.cache', 'ms-playwright');
  function findExecutables(dir, depth = 0, found = []) {
    if (depth > 4 || !fs.existsSync(dir)) return found;
    let entries = [];
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return found; }
    for (const ent of entries) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) findExecutables(p, depth + 1, found);
      else if (/^(chrome|headless_shell|chrome-headless-shell)$/.test(ent.name)) found.push(p);
    }
    return found;
  }
  const browserBins = findExecutables(pwCache);
  const browsers = [...browserCandidates, ...browserBins];
  if (browsers.length) note('浏览器/Playwright 可用', browsers.join(', '));
  else note('无可用浏览器/Playwright', '无法执行真实浏览器启动；已用最小协议客户端 + vm 适配层测试替代');

  note('运行结束', JSON.stringify({ httpPort, wsPort, hostPort, serverLog: serverProc.__logPath, hostLog: hostProc.__logPath, tmpData }));
  fs.writeFileSync(path.join(HERE, 'minimal-client-result.json'), JSON.stringify(clientEvidence, null, 2));
  if (preloadResult) {
    fs.writeFileSync(path.join(HERE, 'preload-vm-result.json'), JSON.stringify({
      rewrite: preloadResult.rewrite,
      xhrOpens: preloadResult.xhrOpens,
      fetchCalls: preloadResult.fetchCalls,
      wsUrls: preloadResult.wsUrls,
      sysInfo: preloadResult.sysInfo,
      wxIsBl: preloadResult.wxIsBl,
      sqsdkIsLocal: preloadResult.sqsdkIsLocal,
      subpackageOk: preloadResult.subpackageOk,
    }, null, 2));
  }
} catch (e) {
  fail('运行中未捕获异常', e && e.stack ? e.stack : String(e));
  if (serverProc) {
    try { console.log('--- private-server log tail ---\n' + serverProc.__readLogTail()); } catch {}
  }
  if (hostProc) {
    try { console.log('--- local-host log tail ---\n' + hostProc.__readLogTail()); } catch {}
  }
} finally {
  await killTree(hostProc);
  await killTree(serverProc);
  // 只清理本脚本在本人目录下创建的临时数据目录。
  try {
    if (path.dirname(tmpData) === HERE && path.basename(tmpData).startsWith('.tmp-data-')) {
      fs.rmSync(tmpData, { recursive: true, force: true });
    }
  } catch {}
}

const failed = results.filter((r) => !r.ok);
const passed = results.filter((r) => r.ok && !r.note);
const notes = results.filter((r) => r.note);
console.log(`\nRESULT: PASS ${passed.length} / FAIL ${failed.length} / NOTE ${notes.length}`);
for (const f of failed) console.log(`FAILED: ${f.name} :: ${f.detail}`);
for (const n of notes) console.log(`NOTE: ${n.name} :: ${n.detail}`);
fs.writeFileSync(RESULT_JSON, JSON.stringify({
  generatedAt: new Date().toISOString(),
  startedAt,
  ports: { httpPort, wsPort, hostPort },
  pass: passed.length,
  fail: failed.length,
  note: notes.length,
  results,
}, null, 2));
process.exit(failed.length ? 1 : 0);
