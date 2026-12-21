// 指尖像素城 · 浏览器内迷你 CommonJS 加载器
//
// - 所有 app 文件从 /app/** 同步 XHR 读取（本地服务，同步即可，保持微信小游戏 require 的同步语义）
// - 模块内 require 相对当前模块目录解析；无 ./ 前缀的按 app 根解析（与原微信小游戏语义一致）
// - 拦截 37 SDK：require("./37sdk/sdk-MIX-BL-4.6.9") 返回 host-shim 的本地 SQSDK，不加载真实 37 SDK
// - 不修改任何原始 app 文件；带 sourceURL 便于堆栈调试
(function () {
  'use strict';
  const W = window;
  const APP_BASE = '/app/';
  const log = (...a) => (W.__xkLog ? W.__xkLog(...a) : console.log('[require]', ...a));
  const cache = new Map();

  function normalize(p) {
    const out = [];
    for (const seg of String(p).replace(/\\/g, '/').split('/')) {
      if (!seg || seg === '.') continue;
      if (seg === '..') { if (out.length) out.pop(); continue; }
      out.push(seg);
    }
    return out.join('/');
  }
  function dirname(p) {
    const i = p.lastIndexOf('/');
    return i < 0 ? '' : p.slice(0, i);
  }
  function isMockSdk(p) {
    return /(^|\/)37sdk\/sdk-MIX-BL-4\.6\.9(\.js)?$/.test(p);
  }
  // 可选：跳过 Splash（first-screen.js）的独立 WebGL 上下文使用。
  // 该 splash 在 SwiftShader/无头环境下与后续 Cocos 引擎共用同一 canvas 上下文会
  // 触发 GPU 进程崩溃（exit_code=11 → context lost → 所有 shader 编译失败）。
  // 它只是启动 Logo 动画，不影响登录与主流程；默认启用跳过，可用 ?splash=1 恢复。
  function skipSplash() {
    try { return new URLSearchParams(W.location.search).get('splash') !== '1'; } catch (e) { return true; }
  }
  function firstScreenStub() {
    return {
      __esModule: true,
      default: { start() { log('first-screen stub: splash skipped'); }, end() {} },
      start() { log('first-screen stub: splash skipped'); },
      end() {},
    };
  }
  function mockSdkModule() {
    const sdk = (W.__SQHostShim && W.__SQHostShim.SQSDK) || W.SQSDK || {};
    return { __esModule: true, default: sdk };
  }
  function fetchSync(path) {
    const xhr = new XMLHttpRequest();
    try {
      xhr.open('GET', APP_BASE + path, false);
      xhr.send(null);
    } catch (e) {
      return { error: e };
    }
    if (xhr.status !== 200) return { status: xhr.status };
    return { status: 200, text: xhr.responseText };
  }
  function locate(spec) {
    // spec 已归一化（相对 app 根）
    let p = normalize(spec);
    // 去掉误加的 /app 前缀
    if (p.startsWith('app/') && !/^app\//.test(p.replace(/^app\//, ''))) {
      // 只有在 app/ 下找不到时才尝试；先按原路径试
    }
    const candidates = [];
    if (/\.(js|json)$/i.test(p)) candidates.push(p);
    else {
      candidates.push(p + '.js');
      candidates.push(p + '/index.js');
      candidates.push(p);
    }
    for (const c of candidates) {
      const r = fetchSync(c);
      if (r.status === 200) return { path: c, text: r.text };
    }
    const tried = candidates.map((c) => APP_BASE + c).join(', ');
    throw new Error('require: cannot find module "' + spec + '" (tried ' + tried + ')');
  }
  function evaluate(path, text) {
    if (/\.json$/i.test(path)) {
      const mod = { exports: JSON.parse(text), loaded: true };
      cache.set(path, mod);
      return mod.exports;
    }
    const mod = { exports: {}, loaded: false, id: path };
    cache.set(path, mod);
    const localRequire = makeRequire(dirname(path));
    let fn;
    try {
      fn = new Function(
        'require', 'module', 'exports', '__filename', '__dirname',
        text + '\n//# sourceURL=' + APP_BASE + path
      );
    } catch (e) {
      cache.delete(path);
      e.message = 'require: syntax/eval error in ' + path + ': ' + e.message;
      throw e;
    }
    try {
      fn.call(W, localRequire, mod, mod.exports, APP_BASE + path, APP_BASE + dirname(path));
    } catch (e) {
      cache.delete(path);
      if (e && !e.__xkModuleWrapped) {
        e.__xkModuleWrapped = true;
        e.message = 'require: error while evaluating ' + path + ': ' + (e.message || e);
      }
      throw e;
    }
    mod.loaded = true;
    return mod.exports;
  }
  function makeRequire(baseDir) {
    function req(spec) {
      if (typeof spec !== 'string') throw new TypeError('require: specifier must be a string');
      let p;
      if (spec.startsWith('./') || spec.startsWith('../')) p = normalize((baseDir ? baseDir + '/' : '') + spec);
      else p = normalize(spec.replace(/^\/+/, ''));
      if (isMockSdk(p)) return mockSdkModule();
      if (skipSplash() && (p === 'first-screen' || p === 'first-screen.js')) return firstScreenStub();
      if (cache.has(p)) return cache.get(p).exports;
      // 未带扩展名时，cache 里可能按补全后的路径存着
      const ext = /\.js$/i.test(p) ? null : p + '.js';
      if (ext && isMockSdk(ext)) return mockSdkModule();
      if (ext && cache.has(ext)) return cache.get(ext).exports;
      const idx = p + '/index.js';
      if (cache.has(idx)) return cache.get(idx).exports;
      const found = locate(p);
      if (found.path !== p && cache.has(found.path)) return cache.get(found.path).exports;
      return evaluate(found.path, found.text);
    }
    req.resolve = (spec) => {
      if (spec.startsWith('./') || spec.startsWith('../')) return normalize((baseDir ? baseDir + '/' : '') + spec);
      return normalize(String(spec).replace(/^\/+/, ''));
    };
    req.cache = cache;
    return req;
  }

  const rootRequire = makeRequire('');
  W.require = rootRequire;
  W.module = { exports: {} };
  W.exports = W.module.exports;
  W.__xkRequireCache = cache;
  log('require installed (app root ' + APP_BASE + ')');
})();
