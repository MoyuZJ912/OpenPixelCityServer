#!/usr/bin/env node
// verifier-host 浏览器探测（独立于 runtime-spike 的脚本）：
// 用已安装的 Playwright-core + Chrome Headless Shell 打开 local-host 页面，记录
// 控制台/页面错误/请求 URL/注入状态/Canvas WebGL 状态，并保存截图。
// 运行：node integration/verify-swarm/host/browser_probe.mjs [url] [waitMs]
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const url = process.argv[2] || 'http://127.0.0.1:18090/';
const waitMs = Number(process.argv[3] || 15000);
const outPrefix = process.argv[4] || 'browser-probe';
const runtimePkg = process.env.XK_PLAYWRIGHT_PKG || '';
const executablePath = process.env.XK_CHROME || '';

const requireFromRuntime = createRequire(runtimePkg);
const { chromium } = requireFromRuntime('playwright-core');

const consoleLogs = [];
const pageErrors = [];
const requests = [];
const failed = [];

const browser = await chromium.launch({
  executablePath,
  headless: true,
  args: [
    '--no-sandbox', '--disable-setuid-sandbox', '--disable-dev-shm-usage',
    '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist',
    '--autoplay-policy=no-user-gesture-required',
  ],
});
const page = await browser.newPage({ viewport: { width: 720, height: 1280 }, hasTouch: true, isMobile: true });
page.on('console', (msg) => consoleLogs.push({ type: msg.type(), text: msg.text().slice(0, 800) }));
page.on('pageerror', (err) => pageErrors.push(String(err && err.message ? err.message : err).slice(0, 800)));
page.on('request', (req) => requests.push(req.url()));
page.on('requestfailed', (req) => failed.push({ url: req.url(), failure: req.failure()?.errorText || '' }));

const evidence = {
  kind: 'independent headless browser probe',
  startedAt: new Date().toISOString(),
  url, waitMs, executablePath,
  consoleLogs, pageErrors, requests, failed,
  pageState: null,
  screenshot: null,
  ok: false,
};
try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForTimeout(waitMs);
  evidence.pageState = await page.evaluate(() => {
    const c = document.getElementById('GameCanvas');
    let glOk = null;
    try {
      glOk = !!(c && c.getContext('webgl'));
    } catch (e) {
      glOk = 'ERR ' + (e && e.message);
    }
    let sys = null;
    try {
      sys = window.bl && window.bl.getSystemInfoSync ? window.bl.getSystemInfoSync() : null;
    } catch (e) {
      sys = { error: String(e && e.message) };
    }
    return {
      title: document.title,
      readyState: document.readyState,
      bootStatus: document.getElementById('bootStatus')?.textContent || '',
      bootLogTail: (document.getElementById('bootLog')?.textContent || '').slice(-4000),
      hasHostShim: !!window.__SQHostShim,
      hostShimKeys: window.__SQHostShim ? Object.keys(window.__SQHostShim) : [],
      hostShim: window.__SQHostShim ? {
        loginCount: Array.isArray(window.__SQHostShim.__logins) ? window.__SQHostShim.__logins.length : null,
        requestCount: Array.isArray(window.__SQHostShim.__requests) ? window.__SQHostShim.__requests.length : null,
        reportCount: Array.isArray(window.__SQHostShim.__reports) ? window.__SQHostShim.__reports.length : null,
        requestUrls: Array.isArray(window.__SQHostShim.__requests)
          ? window.__SQHostShim.__requests.map((r) => r && r.url).slice(0, 20)
          : [],
      } : null,
      sqsdkIsLocal: !!(window.SQSDK && window.SQSDK.__isLocalHostShim),
      sqsdkType: typeof window.SQSDK,
      blType: typeof window.bl,
      wxIsBl: window.wx === window.bl,
      sdkObjType: typeof window.sdkObj,
      gameGlobalType: typeof window.GameGlobal,
      canvasSize: c ? [c.width, c.height] : null,
      webgl: glOk,
      sysInfo: sys ? {
        statusBarHeight: sys.statusBarHeight, screenWidth: sys.screenWidth, screenHeight: sys.screenHeight,
        windowWidth: sys.windowWidth, windowHeight: sys.windowHeight, platform: sys.platform,
        SDKVersion: sys.SDKVersion, brand: sys.brand, model: sys.model,
        safeAreaBottom: sys.safeArea && sys.safeArea.bottom,
      } : null,
      requireType: typeof window.require,
      loadingManager: !!window.GameGlobal?.LoadingManager,
      systemType: typeof window.System,
      applicationLoaded: !!window.stAfterScene,
    };
  });
  const shot = path.join(HERE, `${outPrefix}.png`);
  await page.screenshot({ path: shot, fullPage: false });
  evidence.screenshot = shot;
  const localOrigins = new Set([new URL(url).origin]);
  evidence.externalRequests = [...new Set(requests.filter((u) => {
    if (/^(data:|blob:|about:)/.test(u)) return false;
    try {
      const x = new URL(u);
      if (x.protocol === 'ws:' || x.protocol === 'wss:') {
        return !(x.hostname === '127.0.0.1' || x.hostname === 'localhost');
      }
      return !localOrigins.has(x.origin);
    } catch {
      return true;
    }
  }))];
  evidence.finishedAt = new Date().toISOString();
  evidence.ok = true;
} catch (e) {
  evidence.error = e && e.stack ? e.stack : String(e);
  try {
    const shot = path.join(HERE, `${outPrefix}.png`);
    await page.screenshot({ path: shot, fullPage: false });
    evidence.screenshot = shot;
  } catch {}
  evidence.finishedAt = new Date().toISOString();
} finally {
  try { await browser.close(); } catch {}
}

fs.writeFileSync(path.join(HERE, `${outPrefix}.json`), JSON.stringify(evidence, null, 2));
console.log(JSON.stringify({
  ok: evidence.ok,
  error: evidence.error || null,
  pageState: evidence.pageState,
  externalRequests: evidence.externalRequests || null,
  pageErrorCount: pageErrors.length,
  consoleErrorCount: consoleLogs.filter((x) => x.type === 'error').length,
  failedCount: failed.length,
  screenshot: evidence.screenshot,
}, null, 2));
process.exit(evidence.ok ? 0 : 1);
