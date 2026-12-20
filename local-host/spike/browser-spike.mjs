#!/usr/bin/env node
// 指尖像素城 · 浏览器运行时 spike（可复现脚本）
//
// 用 Playwright + Chromium headless shell 打开 local-host/server.js 的启动壳，
// 记录加载失败点、shim/wx 调用、WebGL 状态、截图，写到 local-host/logs/。
//
// 运行：
//   node local-host/server.js                      # 8090
//   node local-host/spike/browser-spike.mjs        # 需先装 playwright-core 与 Chromium
//
// 依赖（本机实测路径，可用环境变量覆盖）：
//   XK_PLAYWRIGHT=<path-to>/node_modules/playwright-core  （npm install playwright-core）
//   XK_CHROME=<path-to>/chrome-linux/headless_shell       （Chromium headless shell）
//   系统库：libnss3 libnspr4 libatk* libcups2 libdrm2 libgbm1 libxkbcommon0 libasound2
//            libpango libcairo libatspi libx11 libxcomposite libxdamage libxfixes libxrandr
//   Mesa 软件 OpenGL（比 SwiftShader 稳定）：libegl1 libgles2 libgl1-mesa-dri libegl-mesa0
//   启动参数 --use-gl=angle --use-angle=gl-egl + EGL_PLATFORM=surfaceless + LIBGL_ALWAYS_SOFTWARE=1
//   （SwiftShader 也可启动，但本游戏大约 1.5s 后 GPU 进程崩溃 → 上下文丢失/着色器编译失败）
//
// 说明：本脚本只读页面与本地服务；不发任何外网请求（页面内已被重写到 /__blocked 或本机）。

import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const LOG_DIR = path.resolve(__dirname, "..", "logs");
fs.mkdirSync(LOG_DIR, { recursive: true });

const argv = process.argv.slice(2);
function arg(name, fallback) {
  const i = argv.indexOf("--" + name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
}
const URL_ = arg("url", "http://127.0.0.1:8090/?clean=1");
const WAIT_MS = Number(arg("wait", "25000"));
const CHROME = process.env.XK_CHROME || "";
const PW_MODULE = process.env.XK_PLAYWRIGHT || "playwright-core";
const SHOT = arg("screenshot", path.join(LOG_DIR, "browser-spike.png"));
const LOGFILE = arg("log", path.join(LOG_DIR, "browser-spike.log"));
const USE_MESA = arg("gl", process.env.XK_BROWSER_GL || "mesa") === "mesa";

async function loadPlaywright() {
  const req = createRequire(path.join(PW_MODULE, "package.json"));
  return req(PW_MODULE);
}

if (!fs.existsSync(CHROME)) {
  console.error(`Chromium not found: ${CHROME}`);
  process.exit(2);
}
if (!fs.existsSync(PW_MODULE)) {
  console.error(`playwright-core not found: ${PW_MODULE} (npm install playwright-core)`);
  process.exit(2);
}

const { chromium } = await loadPlaywright();
const args = [
  "--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage",
  "--ignore-gpu-blocklist", "--enable-unsafe-swiftshader",
  ...(USE_MESA ? ["--use-gl=angle", "--use-angle=gl-egl"] : ["--use-angle=swiftshader"]),
];
const env = USE_MESA
  ? { ...process.env, EGL_PLATFORM: "surfaceless", LIBGL_ALWAYS_SOFTWARE: "1" }
  : { ...process.env };

const logLines = [];
function logLine(...a) {
  const text = a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ");
  logLines.push(text);
  console.log(text);
}

const browser = await chromium.launch({ executablePath: CHROME, headless: true, args, env });
const context = await browser.newContext({
  viewport: { width: 720, height: 1280 }, deviceScaleFactor: 1,
  hasTouch: true, isMobile: true,
});
const page = await context.newPage();

// 页面级探针：WebGL 上下文丢失、着色器编译、WebSocket 连接
await page.addInitScript(() => {
  window.__spike = { shaderFail: 0, ctxLost: 0, ctxLostAt: [], compileFirstAt: 0, wsUrls: [], externalRequests: [] };
  const cs = WebGLRenderingContext.prototype.compileShader;
  WebGLRenderingContext.prototype.compileShader = function (sh) {
    const r = cs.call(this, sh);
    try {
      window.__spike.compileFirstAt = window.__spike.compileFirstAt || Math.round(performance.now());
      if (!this.getShaderParameter(sh, this.COMPILE_STATUS)) window.__spike.shaderFail++;
    } catch (e) { /* ignore */ }
    return r;
  };
  const og = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) {
    const c = og.call(this, type, ...rest);
    if (c && /webgl/.test(type)) {
      this.addEventListener("webglcontextlost", () => {
        window.__spike.ctxLost++;
        window.__spike.ctxLostAt.push(Math.round(performance.now()));
      });
    }
    return c;
  };
  const NativeWS = window.WebSocket;
  window.addEventListener("load", () => {
    // preload 之后 WebSocket 已被重写，这里只记录最终使用的 URL 来源
  });
});

const consoleErrors = [];
const externalRequests = [];
page.on("console", (m) => {
  const text = m.text();
  const type = m.type();
  if (type === "error" && !/Failed to load resource/.test(text)) consoleErrors.push(text.slice(0, 300));
  logLine(`[console:${type}] ${text.slice(0, 500)}`);
});
page.on("pageerror", (e) => {
  consoleErrors.push("pageerror: " + (e.message || String(e)));
  logLine(`[pageerror] ${(e.stack || e.message || String(e)).slice(0, 1000)}`);
});
page.on("request", (r) => {
  const u = r.url();
  if (/^https?:\/\//i.test(u) && !u.startsWith("http://127.0.0.1:") && !u.startsWith("http://localhost:") && !u.startsWith("data:") && !u.startsWith("blob:")) {
    externalRequests.push(u);
  }
});
page.on("requestfailed", (r) => logLine(`[reqfail] ${r.method()} ${r.url().slice(0, 200)} :: ${r.failure() && r.failure().errorText}`));

logLine(`# browser-spike ${new Date().toISOString()}`);
logLine(`url=${URL_} chrome=${CHROME} gl=${USE_MESA ? "mesa(llvmpipe)" : "swiftshader"}`);
let gotoError = "";
try {
  await page.goto(URL_, { waitUntil: "domcontentloaded", timeout: 60000 });
} catch (e) {
  gotoError = e.message;
  logLine("[goto error] " + gotoError);
}

// 等待到重要里程碑或超时：shim 登录被调用 / HTTP requests / 固定等待
const deadline = Date.now() + WAIT_MS;
while (Date.now() < deadline) {
  const st = await page.evaluate(() => ({
    login: window.__SQHostShim && window.__SQHostShim.__logins ? window.__SQHostShim.__logins.length : 0,
    scene: window.cc && window.cc.director && window.cc.director.getScene ? (window.cc.director.getScene() && window.cc.director.getScene().name) : null,
    boot: !!window.__xkLog,
  })).catch(() => ({}));
  if (st.login > 0 && st.scene) break;
  await page.waitForTimeout(300);
}
await page.waitForTimeout(2000);

let summary;
try {
  summary = await page.evaluate(() => {
    const shim = window.__SQHostShim;
    const bootLog = document.getElementById("bootLog");
    const lines = (bootLog && bootLog.textContent ? bootLog.textContent : "").split("\n").filter(Boolean);
    return {
      bootStatus: document.getElementById("bootStatus") && document.getElementById("bootStatus").textContent,
      bootLogTail: lines.slice(-15),
      hasGameGlobal: window.GameGlobal === window,
      isWebviewMain: window.__isWebviewMain === true,
      wxIsBl: window.wx === window.bl,
      SQSDK: !!window.SQSDK,
      SystemLoaded: typeof System !== "undefined",
      ccLoaded: !!window.cc,
      scene: window.cc && window.cc.director && window.cc.director.getScene ? (window.cc.director.getScene() && window.cc.director.getScene().name) : null,
      canvas: window.canvas ? [window.canvas.width, window.canvas.height] : null,
      localStorageKeys: Object.keys(localStorage).slice(0, 20),
      shim: shim ? {
        logins: shim.__logins,
        requestCount: shim.__requests ? shim.__requests.length : 0,
        requestSamples: shim.__requests ? shim.__requests.slice(0, 5) : [],
        reportCount: shim.__reports ? shim.__reports.length : 0,
      } : null,
      gl: window.__spike,
      externalRequests: window.__spike ? window.__spike.externalRequests : [],
    };
  });
} catch (e) {
  summary = { evaluateError: e.message };
}

summary.gotoError = gotoError;
summary.externalRequestsObservedByNode = Array.from(new Set(externalRequests)).slice(0, 20);
summary.consoleErrorCount = consoleErrors.length;
summary.consoleErrorSamples = consoleErrors.slice(0, 20);
summary.header = { url: URL_, gl: USE_MESA ? "mesa" : "swiftshader", chrome: CHROME, at: new Date().toISOString() };

try {
  await page.screenshot({ path: SHOT, timeout: 15000 });
  summary.screenshot = SHOT;
  logLine("screenshot saved: " + SHOT);
} catch (e) {
  summary.screenshotError = e.message;
  logLine("screenshot failed: " + e.message);
}

// 里程碑判定（真实结果，不做成功伪装）
const milestones = {
  "页面打开": !gotoError,
  "宿主 shim 安装": summary.SQSDK === true,
  "GameGlobal/__isWebviewMain": summary.hasGameGlobal === true && summary.isWebviewMain === true,
  "wx===bl": summary.wxIsBl === true,
  "SystemJS 已加载": summary.SystemLoaded === true,
  "cc 引擎已加载": summary.ccLoaded === true,
  "场景 game 已加载": summary.scene === "game",
  "SQSDK.login 已被游戏调用": !!(summary.shim && summary.shim.logins && summary.shim.logins.length > 0),
  "业务 HTTP（shim 记录）": !!(summary.shim && summary.shim.requestCount > 0),
  "无外网请求": summary.externalRequestsObservedByNode.length === 0,
  "WebGL 上下文保持（未丢失）": !!(summary.gl && summary.gl.ctxLost === 0),
  "引擎着色器全部编译成功": !!(summary.gl && summary.gl.shaderFail === 0),
  "可视登录页（截图非空白）": false, // 由 REPORT 人工/截图判定；headless 软件 GL 未验证出来
};
summary.milestones = milestones;
summary.ok = milestones["SQSDK.login 已被游戏调用"];
fs.writeFileSync(LOGFILE, logLines.join("\n") + "\n", "utf8");
fs.writeFileSync(path.join(LOG_DIR, "browser-spike-summary.json"), JSON.stringify(summary, null, 2), "utf8");
console.log("\n===== summary =====");
console.log(JSON.stringify(summary, null, 2));
await browser.close();
process.exitCode = summary.ok ? 0 : 1;
