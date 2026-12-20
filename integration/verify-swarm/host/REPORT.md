# verifier-host 独立复核报告（host-shim / local-host / 无外发）

- 复核时间：2026-12-20 15:01–15:31（Asia/Shanghai）；含对 runtime-spike 最终修复与 REPORT 的复核  
- 工作目录：`<server-root>`  
- 运行环境：Node v24.22.3，Linux（Android proot）  
- 写入范围：仅 `integration/verify-swarm/host/**`；未修改实现、原始客户端或其它目录。  
- 复核对象：`local-host/shim/index.js`、`local-host/web/**`、`local-host/server.js`、
  `private-server/src/**`、真实客户端 `app/gamebridge.js` / 37 SDK 字符串表。

## 0. 结论摘要

| 项目 | 结果 |
|---|---|
| Host shim 契约（`CONTRACTS.md §5` / `SWARM-CONTRACT §2.7`） | **PASS 21 / FAIL 0** |
| local-host 启动壳（页面、静态、shim 注入、API 反代、外网阻断、最小客户端） | **PASS 19 / FAIL 0** |
| 静态外发 / 凭据审计（`private-server/src` + `local-host`） | **PASS 13 / FAIL 0 / WARN 1 / INFO 8** |
| 仓库自带 shim 测试（`node --test local-host/test/shim.test.mjs`） | **PASS 11 / FAIL 0** |
| 真实无头浏览器（headless Chromium，最终代码） | 页面/shim/引擎已加载，**游戏已调用 `SQSDK.login` 一次**并发出 `ip/addr`、`serversV15`、`notices`；无外网请求；但软件 GL 下 GPU/WebGL context 崩溃、shader 编译失败，**白屏，未显示登录页** |
| 最小协议客户端（替代证据，非浏览器） | 10006/10002/10000/10004/11716/10005/10003 **全部成功**（共享 codec，含小端修正后） |
| `local-host/spike/REPORT.md` | **已落盘并复核**（最终 365 行；runtime-spike 已按本复核修正 mini-client 为共享 codec，ALL_OK 16） |

**总体判断：host-shim 与本地启动壳的契约、静态无外发面通过独立复核。**
当前真实浏览器路径已修复 `wxfile://` 资产映射并进入登录流程（宿主 `SQSDK.login` 1 次、
`ip/addr`/`serversV15`/`notices` 均已发出），但无头软件 GL 下 GPU/WebGL context 崩溃
导致 shader 全部编译失败、画面空白，**不能宣称浏览器已完成可视登录页、选角或进主城**。
最小协议客户端验证的是网关链路，不是 Cocos 界面路径。

---

## 1. Host shim 契约逐项（命令行：`node integration/verify-swarm/host/shim_verify.mjs`）

最终输出：`RESULT: PASS 21 / FAIL 0 (total 21)`。结果见 `shim-verify-result.json` / `shim-verify.out`。

### 1.1 加载与注入（vm 中直接运行磁盘上的 ES module）

- PASS 磁盘 `local-host/shim/index.js` 以 `vm.SourceTextModule` 加载成功，导出
  `createShim` / `installShim` / `createHostShim`（`createHostShim === createShim`）。
- PASS `installShim` 注入 `window` / `globalThis` 的 `bl`、`wx`、`SQSDK`、`SQSubscribeSDK`、
  `sdkObj`、`isBilibili`、`bclfdayin`、`xknetprint`、`__SQHostShim`；`wx === bl`。
- PASS 方案 A 保护：把 `window.SQSDK` 赋值为假“真实 37 SDK”对象会被忽略，仍指向本地 shim。

### 1.2 bl / wx 方法面

- PASS `CONTRACTS §5` 列出的 37 个 `bl` 方法全部为函数。
- PASS `wx` 兼容方法（`getSystemInfoSync`、`loadSubpackage`、`onMemoryWarning`、`triggerGC`、`login`）。
- PASS `wx.loadSubpackage` 成功回调、`wx.onMemoryWarning` 不抛错、`wx.triggerGC` 成功、
  `wx.login` 返回 `code:0`。

### 1.3 关键回调 shape

- PASS `bl.getSystemInfoSync()` 含 `statusBarHeight / screenHeight / screenWidth / windowWidth /
  windowHeight / platform / system / brand / model / SDKVersion / safeArea.bottom`，数值/字符串类型正确，
  `SDKVersion = "4.0.0"`（版本比较 `>= 3.99.4`）。
- PASS `getWindowInfo`、`getSystemInfo({success})`、`getLaunchOptionsSync`（`query` 对象、`scene` 数字）。
- PASS `getUpdateManager().checkUpdate({success})` → `success({hasUpdate:false})`；
  `onCheckForUpdate` 回调 `{hasUpdate:false}`；`applyUpdate` 有成功回调。
- PASS `showModal` **同步返回**：success 在函数返回前已收到 `{confirm:false,cancel:true}`，不阻塞。
- PASS `bl.login` 本地返回 `{code:0,data:{uid:"100001",token:"local-token-100001"}}`。
- PASS `bl.reportScene` / `navigateToScene` / `checkScene` 本地成功（`checkScene` 返回 `isExist:false`）。

### 1.4 SQSDK / SQSubscribeSDK

- PASS `SQSDK` 契约方法 + 主包实际用到的 40 个 `SQSDK.*` 方法全部可调用。
- PASS `SQSDK.login(info, ok, fail)` 回调精确为：
  `{uid:"100001", token:"local-token-100001", pid:"823", gid:"1023513",
    openid:"open-100001", user:{uid:"100001"}}`，不触发 fail。
- PASS `SQSDK.getCpParams` → `{state:0,data:{region_id:1}}`；`SQSDK.init` → `{state:0}`。
- PASS 其余 `SQSDK` 方法/缺失方法容忍无回调，均本地成功；不破坏 `__esModule`/`then` 判定。
- PASS `SQSubscribeSDK.init` / `showSubscribe` / 缺失方法均回调 `code:0`。
- PASS 本地存储同步/异步 `set/get/remove` 读写一致。

### 1.5 无外发与 bl.request

- PASS shim 源码（去注释后）不含 `fetch` / `XMLHttpRequest` / 出站 `WebSocket` /
  `http(s).request` / `net.connect` / `node:` import / `require(`。
- PASS `bl.request` 对 **69 个 URL**（37 SDK `sdk-api-map.json` 全量 + 8rn4u/bilibili/biligame/
  37.com.cn/shanyu/37hwin/akbing/本地/未知域名）全部本地同步 success：
  `statusCode:200`、`data.state:0`、`complete` 调用一次、不 fail。
  假 `fetch` / `XMLHttpRequest` / `WebSocket` 计数 **全部为 0**。
- PASS `bl.reportScene` 记录到 `shim.__reports`，无网络。
- PASS 最小化 URL 分类：8rn4u/37.com.cn/37mobile → `37`；bilibili → `bilibili`；
  biligame → `biligame`；shanyu/37hwin → `analytics`；akbing → `game`。

### 1.6 真实 gamebridge.js（vm，require 拦截 37sdk）

- PASS 顶层加载不报错：`require` 仅调用 1 次，参数为 `./37sdk/sdk-MIX-BL-4.6.9`，
  返回本地 `shim.SQSDK`；未执行真实 37 SDK。
- PASS `window.SQSDK` 仍为本地 shim；`globalThis.sdkObj` 为对象且 `checkUpdate` 为函数；
  `JSON.parse('') === null`、`JSON.parse('   ') === null`、正常 JSON 正常解析。
- PASS `gamebridge` 内联 `sdkObj` 走 `bl` 本地调用：`checkUpdate`（`bilihasUpdate=false`）、
  `entgame`（reportScene 记录）、`createClubBtn`（返回 `show/hide/destroy`）、
  `clipboard`、`inService`、`getDevInfo`，fake 网络计数为 0。
- PASS 之后直接赋值 `window.SQSDK = {fakeRealSdk:true}` 仍被保护拦截。

---

## 2. local-host 启动壳（命令行：`node integration/verify-swarm/host/verify-host-server.mjs`）

脚本用随机本地端口启动 `private-server/src/main.js` 与 `local-host/server.js`，结束自动清理。
最终输出：`RESULT: PASS 19 / FAIL 0 / NOTE 3`。结果见 `host-server-verify-result.json` / `host-server-verify.out`。

### 2.1 页面 / 静态 / shim 注入

- PASS `GET /` → 200 `text/html`，含 `GameCanvas`，无外链 `<script src>` / `<link href>`、无外部 URL。
- PASS `GET /web/main.js` → 200，含 `import('/shim/index.js')` 与 `installShim(`，无代码级外部 URL。
- PASS `GET /shim/index.js` → 200，内容与磁盘 `local-host/shim/index.js` 逐字节一致。
- PASS `GET /web/preload.js` → 200，与磁盘一致，含外部请求 `/__blocked` 阻断逻辑。
- PASS `GET /web/require.js`、`/web/boot.js` → 200。
- PASS `/formal/bilibili/ver.json` 与磁盘一致，`chkVer=""`。
- PASS `/formal/bilibili/config/a4c5hieve_cfg.bin` 与磁盘一致；
  `/formal/bilibili/remote/main/config.71f58.json` 可取且一致；
  `/formal/newwxxk/xkclubimg.png` 可取。
- PASS 服务 `settings.ad377.json` 时把 `server` 改写为
  `http://127.0.0.1:<hostPort>/formal/bilibili/`（原文件未改）。
- PASS `/app/gamebridge.js` 与原始客户端逐字节一致（壳没有改客户端文件）。

### 2.2 本地 API 反代 / 阻断

- PASS `/health` → 反代 `private-server` 健康检查，`backendHealth:200`。
- PASS 签名 `POST /api/serversV15` → 200，返回 `ds[0]`：
  `h:"127.0.0.1"`、`port:<wsPort>`、`isWss:false`、`state:0`、`wss:false`。
- PASS 签名 `GET /api/ip/addr`（`country_name:"CN"`）与 `POST /api/notices`（`data:[]`）。
- PASS 错误签名 → 400 `{"error":"bad sign"}`。
- PASS `/__blocked?u=https://example.com/x` → 502 `blocked_external_request`。
- PASS `vm` 加载真实 `/shim/index.js` + `/web/preload.js`：
  - CDN URL → `origin/formal/...`；`xk-cn-reg` → `origin/api/...`；
    其它外网 → `origin/__blocked?u=...`；
  - XHR open 被重写到本地 `/api/serversV15`；
  - fetch 外网被重写到 `/__blocked`；
  - `new WebSocket('wss://xk-cn-websocket.akbing.com/...')` → `ws://127.0.0.1:9001/...`；
  - `window.bl.getSystemInfoSync().windowWidth === 720`；`wx === bl`；
    `window.SQSDK === window.__SQHostShim.SQSDK`；`bl.loadSubpackage` success 回调成功。

### 2.3 最小协议客户端（非浏览器，真实本地链路）

`minimal-client.mjs` 用 host-shim 的本地 `SQSDK.login` 数据，经 local-host `/api` 签名请求，
再连接本地 WS 网关：

- PASS host-shim `SQSDK.login` → `uid=100001`, channel `1023513_823`。
- PASS `/api/ip/addr` → `{city_name:"Local", region_name:"Local", country_name:"CN"}`。
- PASS `/api/serversV15` → 本地 `127.0.0.1:<wsPort>`，`isWss:false`，`state:0`。
- PASS `/api/notices` → 空数组。
- PASS WS：`S->C 10006 {s2e3q:39,k2e3y:22}`；发 `10002` 收到 `t2i3me`。
- PASS `10000` 登录：`c2o3de:1`、回调 shape 正常、`c2l3ient_ver` 回声。
- PASS `10004` 创建角色：`c2o3de:1`、`p2l3ayer_id:"0~100001"`、名字/性别正确。
- PASS `11716` 改名：`c2o3de:1`、`n2a3me:"本地验证角色"`。
- PASS `10005` 进入角色：`c2o3de:1`；随后收到 `S->C 10003 {t2i3me, o2p3en_time}`。
- 说明：这是网关层面的“登录→角色→进入”链路，**不等同于浏览器加载 Cocos 界面并进入主城**。
  最终复跑时 `private-server` 已注册 168 个 handler（15:29 复跑 `run-logs/private-server-12572.log`）。
  最小客户端验证在进入 `10003` 回包后停止，未验证主城具体业务系统/UI。

---

## 3. 真实无头浏览器尝试（独立于 runtime-spike，最终代码）

工具：Playwright-core（`<playwright-runtime>/node_modules/playwright-core`）+
Chrome Headless Shell（`<chromium-dir>/headless_shell`）。
脚本：`browser_probe.mjs`；最终结果：`browser-probe-final3.json` / `.png`
（2026-12-20 15:29:44–15:30:00）。此前 15:16 的 `browser-probe-final*` 结果在
runtime-spike 15:18–15:23 的 `wxfile`/`first-screen` 修复之前，已被本结果取代。

### 3.1 已通过的部分

- PASS 页面加载完成（`document.readyState="complete"`），标题为“指尖像素城 · 本地启动壳”。
- PASS host shim 注入：`__SQHostShim` 存在，`SQSDK.__isLocalHostShim` 为真，`wx === bl`，
  `sdkObj` 存在；`window.__SQHostShim.__logins.length === 1`，说明游戏调用了本地
  `SQSDK.login` 一次；`__reports` 有 6 条本地 `reportScene`。
- PASS `WebGL ready after 121ms`（ANGLE/SwiftShader）；最终 `canvasSize=[720,1280]`、`webgl=true`。
- PASS `wx.loadSubpackage -> local success src` / `game`；`System` 已加载；
  `applicationLoaded=true`；`bootLog` 出现 `game.js executed`；
  默认路径输出 `first-screen stub: splash skipped`（`?splash=1` 可恢复原 first-screen）。
- PASS 登录链路 HTTP：bootLog 出现
  `XHR rewrite .../ip/addr -> /api/ip/addr`、
  `.../serversV15 -> /api/serversV15`、`.../notices -> /api/notices`。
- PASS **没有真实外网请求**：120 个请求只有 `http://127.0.0.1:18090` 与 `blob://`；
  `pageErrors=0`；`failed=0`；`externalRequests=[]`；`wxfile://` 失败已为 0
  （`wxfile → blob` 映射修复生效）。

### 3.2 仍未通过的部分（阻塞项）

- 80 条 console error，其中 20 条 `Shader source dump`、多个
  `VertexShader in 'occlusion-query|standard|shadow-caster|unlit...' compilation failed`，
  以及 17 条 require.js 无扩展名探测产生的 404；无网络失败。
- 最终截图 `browser-probe-final3.png` 为空白页面（仅启动壳面板），**未显示登录页**，
  更没有选角 / 主城界面。
- 与 runtime-spike 的定位一致：无头软件 GL 下 GPU/WebGL context 丢失，
  shader 编译失败导致白屏；不是 JS 加载、shim 或业务 HTTP 的失败。
  runtime-spike 的 `browser-spike-summary.json` 记录 `ctxLost=2`、`shaderFail=2`
  和 `?splash=1` 运行的 first-screen 失败；我们独立观察到同类 shader 失败与白屏。

### 3.3 时效与瞬态记录

- 15:07/15:08 探测（最终修复前）：`first-screen.js` 报
  `Cannot read properties of null (reading 'enable')`，确认是软件 GL 初始化瞬态问题；
  runtime-spike 之后加了 WebGL 预创建与 `waitForWebGL`，并把默认路径改为可跳过 splash。
- 15:16 探测（wxfile blob 修复前）：86 个 `wxfile://...` 请求失败、648 条 console error。
  该问题已在 15:18 的 `preload.js` 修复；15:29 的最终探测中失败数为 0。
- `?splash=1` 仍恢复原 first-screen；runtime-spike 15:24 的 Mesa 运行日志仍记录
  first-screen/`ctxLost` 失败，说明 GPU context 丢失问题未消失。

### 3.4 对 runtime-spike `local-host/spike/REPORT.md` 的复核

- 文件已落盘（截至 15:30:22 为 365 行、22843 字节），已通读并与独立实测核对。
- 已确认：`wxfile→blob`、settings 同步读取回退、WebGL 预创建/可选无 splash、
  浏览器到达 `SQSDK.login` + `ip/addr`/`serversV15`/`notices`、软件 GL 下 GPU
  context 丢失/白屏、`ws_client.mjs`/`frame_sim.mjs` 旧帧格式问题。
- 复核中发现一处时效问题并已反馈：原 `mini-client` 的 ALL_OK 15 是对 15:18 启动、
  仍加载大端旧 codec 的 8088/9001 进程测得的；codec 于 15:21 按真实客户端改为小端后，
  旧 mini-client 在全新实例上 FAILED 5/13。runtime-spike 已将其帧函数改为
  import 共享 codec，并在全新 18188/19101 实例实测 **ALL_OK 16**
  （`local-host/logs/mini-client-run-le.log`，含 10004/11716 新建角色）。
- 我方复跑更新后的 `mini-client.mjs --http 18088 --ws 19001 --static 18090`
  → **ALL_OK 15**（已有角色分支；新建分支由我方 `minimal-client.mjs` 的
  verify-host-server 用例覆盖），结果一致。
- 仍存跨组问题：`integration/verify-dsh/ws_client.mjs`、`frame_sim.mjs` 未同步
  小端 + seq + 去内层 id；`integration/verify-dsh/CONTRACTS.md §1` 和
  `integration/SWARM-CONTRACT.md §0.4` 仍有“大端”旧表述。该问题不影响
  private-server/浏览器真实客户端（当前为小端），但会误导后续独立验证脚本。

---

## 4. 静态外发 / 凭据审计

命令行：`node integration/verify-swarm/host/static_audit.mjs`  
最终输出：`RESULT: PASS 13 / FAIL 0 / WARN 1 / INFO 8`（`static-audit-result.json` / `static-audit.out`）。

### 4.1 服务端 `private-server/src`

- PASS 无 `fetch` / `XMLHttpRequest` / 出站 `WebSocket` / node HTTP client / `net.connect` /
  DNS / `child_process` 调用。仅有 2 处 `WebSocketServer`：
  `ws/gateway.js:6 import { WebSocketServer } from "ws"`、
  `ws/gateway.js:660 new WebSocketServer({ server })`（本地监听）。
- PASS 第三方依赖仅 `ws`；其余为相对模块 / `node:` 内置。
- PASS `private-server/src` 中唯一外部域名相关字符串是
  `http/handler.js:321 "cdn-dhxk.akbing.com"`，用于拼接本地 `external/` 静态目录，不是发请求。
- PASS 业务 HTTP handler 只读写本地文件/返回 JSON；未发现对外请求或代理。

### 4.2 `local-host`

- PASS `shim/index.js` 无 fetch/XHR/WebSocket/HTTP 客户端调用；
  唯一外部 URL 字面量为
  `https://cdn-dhxk.akbing.com/formal/newwxxk/xkclubimg.png`，仅作为
  `createGameClubButton` 的 image 参数，不抓取。
- PASS `server.js` 的 `http.request` / `http.get` 只用于反代 `BACKEND`（默认
  `http://127.0.0.1:8088`）；health 也访问本地 `BACKEND`。
- INFO `--backend` / `XK_BACKEND` 可由运行者改为非本地地址；本次运行使用本地地址。
- PASS `web/index.html` 无外部 script/link/url 引用；`web/main.js` 通过 import 安装 shim。
- PASS `web/preload.js` 无 `https://` 硬编码外部资源 URL；将 cdn-dhxk/xk-cn-reg 重写到本机，
  其它外网 XHR/fetch/img/audio 打到 `/__blocked`。
- PASS web shell 中仅注释含 `http://` 字样；无外部加载。
- WARN `web/preload.js` 的 WebSocket 只重写 `*.akbing.com`；未知外网 WebSocket 会透传
  （已在 `preload-vm-result.json` 实测 `new WebSocket('wss://pvt-api.8rn4u.com/x')` 未被改写）。
  当前方案 A/37 SDK 绕过路径未见非 akbing 的外部 WS 调用；属加固项。

### 4.3 凭据 / 密钥落盘

- PASS `private-server/src` + `local-host` 未发现 `SESSDATA`、`DedeUserID`、`bili_jct`、`buvid3`、
  `access_key`、`refresh_token`、`Authorization: Bearer`、`password=...`、非空 `appkey`、
  API/secret key、带账号密码的 URL 等真实凭据字面量。
- 仅存在预期本地值：`local-token-*`、`uid 100001`、公开游戏 appId、`gid=1023513`/`pid=823`、
  客户端协议常量 `seriKey`（`t63m28VK1kypccnnD43qwYb2m`，来自 `basepf.ts`，不是账号密钥）。
- INFO `private-server/data/store.json` 有 1 个账号，token 为 `local-token-*` 前缀（本地测试账号），
  非真实 B站/37 账号。
- INFO 未发现 `.env` / credential 文件。

### 4.4 上报类本地 success

- PASS `bl.reportScene` 与 `bl.request` 静态实现为本地成功；`shim_verify.mjs`
  对全部 69 个 37/上报 URL 做了无网络实测（含 8rn4u、bilibili.com、biligame.com、
  37.com.cn、shanyu、37hwin 等）。
- 当前 `private-server` 没有主动外发上报的 handler；上报类调用在宿主 shim 侧已本地化。

---

## 5. 问题列表

| # | 严重度 | 位置 | 问题与复现 |
|---|---|---|---|
| 1 | **High（浏览器端到端阻塞，环境侧）** | 无头 Chromium 的软件 GL / Cocos 渲染（非 host-shim） | 游戏已调用 `SQSDK.login` 并发出 `ip/addr`/`serversV15`/`notices`，但引擎初始化阶段 WebGL context 丢失、shader 编译失败（最终探测 80 条 console error，多个 `VertexShader ... compilation failed`），截图空白、无登录页。复现：`node integration/verify-swarm/host/browser_probe.mjs http://127.0.0.1:18090/ 15000 browser-probe-final3`；runtime-spike 的 `logs/browser-spike-summary.json` 记录 `ctxLost=2`/`shaderFail=2`。需要硬件 GL 的手机/桌面浏览器或 Android WebView 复验。 |
| 2 | Medium（独立验证工具/文档时效） | `integration/verify-dsh/ws_client.mjs`、`frame_sim.mjs`、`CONTRACTS.md §1`、`SWARM-CONTRACT.md §0.4` | 真实客户端/当前 codec 为**小端**，C→S 带 seq、S→C 无内层 id；旧脚本仍是大端帧头且无 seq/带内层 id。`node integration/verify-dsh/ws_client.mjs --host 127.0.0.1 --port 19001 --uid 100001` 复现 `FAILED 4/4`。runtime-spike 已更新其 mini-client 并修正 REPORT；旧 `ws_client/frame_sim` 与契约里“大端”旧表述待对应 worker/lead 更新。 |
| 3 | Low | `local-host/web/preload.js` WebSocket 封面 | 仅重写 hostname 以 `.akbing.com` 结尾的 WS；其它外部 `wss://` 会透传。复现：`preload-vm-result.json.wsUrls` 含未被改写的 `wss://pvt-api.8rn4u.com/x`。当前代码路径不触发，但属于“不允许真实外网”加固缺口。建议未知外网 WS 统一改为本地失败/`/__blocked`。 |
| 4 | Low / 运维约束 | `local-host/server.js` `BACKEND = arg("backend", process.env.XK_BACKEND || "http://127.0.0.1:8088")` | 运行者可把反代目标改为非本地地址，届时 local-host 会把 `/formal`、`/api` 转发过去。默认值本地，本次实测本地；应保持本地或加白名单限制。 |
| 5 | 未就绪（阶段缺口） | 真实浏览器 Web 路径 | 未显示可视登录页，未完成选角/主城界面。已确认游戏自动调用本地 `SQSDK.login` 并发出登录流程 HTTP；最小协议客户端验证到 10003 回包。 |

> 已解决/复核通过的旧问题：15:16 探测到的 86 个 `wxfile://` 请求失败已由
> runtime-spike 的 `wxfile → blob` 映射修复，15:29 最终探测 `failed=0`、无 `wxfile` 失败、
> `externalRequests=[]`；原 `spike/REPORT.md` 缺失问题已随报告落盘消除。

---

## 6. 未就绪项

1. **真实浏览器可视登录页/选角/主城**：未完成；阻塞于软件 GL 下 GPU/WebGL context
   丢失与 shader 编译失败（问题 #1）。已取得的真实浏览器阶段：页面/shim/引擎加载、
   `SQSDK.login` 调用、`ip/addr`/`serversV15`/`notices` 本地重写、无外网请求；
   画面空白，没有可点击的登录页。
2. **主城业务 UI/系统**：我方 minimal-client 只验证到 `10003`；最终 `private-server`
   注册 168 个 handler（15:29 复跑），但没有通过真实客户端界面验证主城玩法。
3. **真机/WebView**：仅测无头 Chromium（SwiftShader）；runtime-spike 也测过 Mesa
   llvmpipe，均有 GPU context 丢失。手机 Chrome/Android WebView 尚未验证。
4. **跨组验证工具同步**：`integration/verify-dsh/ws_client.mjs`、`frame_sim.mjs`
   及 `CONTRACTS.md`/`SWARM-CONTRACT.md` 的“大端/旧帧”表述未同步；不属于 host 实现，
   但会继续产生 4/4 FAIL 的误导结果。

> `local-host/spike/REPORT.md` 已落盘并复核（截至 15:30:22），不再是未就绪项；
> runtime-spike 的 `mini-client` 已按复核改为共享 codec，全新实例 ALL_OK 16。

---

## 7. 复现命令与输出

```bash
cd <server-root>

# 1) 独立 shim 契约 + gamebridge + 无网络
node integration/verify-swarm/host/shim_verify.mjs
# RESULT: PASS 21 / FAIL 0 (total 21)

# 2) 静态外发/凭据审计
node integration/verify-swarm/host/static_audit.mjs
# RESULT: PASS 13 / FAIL 0 / WARN 1 / INFO 8

# 3) 自带 shim 测试
node --test local-host/test/shim.test.mjs
# tests 11 / pass 11 / fail 0

# 4) 启动壳（随机本地端口，自动启动/清理 private-server + local-host）
node integration/verify-swarm/host/verify-host-server.mjs
# RESULT: PASS 19 / FAIL 0 / NOTE 3
# 最终随机端口示例：http=41693 ws=43493 host=38389
# 最终 private-server 日志：registered handlers=168

# 5) 真实无头浏览器探测（需先有 local-host 在运行，例如端口 18090）
node private-server/src/main.js --http-port 18088 --ws-port 19001 \
  --data-dir /tmp/xk-host-verify-data >/tmp/xk-private.log 2>&1 &
node local-host/server.js --port 18090 --backend http://127.0.0.1:18088 >/tmp/xk-host.log 2>&1 &
node integration/verify-swarm/host/browser_probe.mjs http://127.0.0.1:18090/ 15000 browser-probe-final3
# 输出：ok true；externalRequests=[]；失败请求=0；consoleErrorCount=80（shader 编译失败）；
#       pageState.webgl=true；applicationLoaded=true；hostShim.loginCount=1、reportCount=6

# 6) runtime-spike 证据复核
node local-host/spike/mini-client.mjs --http 18088 --ws 19001 --static 18090
# 更新后的共享 codec 版本：ALL_OK 15（已有角色分支）；其全新实例 ALL_OK 16 见 logs/mini-client-run-le.log
node integration/verify-dsh/ws_client.mjs --host 127.0.0.1 --port 19001 --uid 100001
# 仍为旧帧格式：FAILED 4/4
```

> 备注：`verify-host-server.mjs` 的 NOTE 会报告 `spike/REPORT.md 存在`（报告大小会随
> runtime-spike 更新而变化）；`browser_probe.mjs` 的环境变量可指定 `XK_PLAYWRIGHT_PKG` /
> `XK_CHROME`。本报告以最终复跑时间 15:29–15:30 为准。

---

## 8. 产物文件（均在 `integration/verify-swarm/host/`）

- `shim_verify.mjs` / `shim-verify-result.json` / `shim-verify.out`
- `static_audit.mjs` / `static-audit-result.json` / `static-audit.out`
- `minimal-client.mjs` / `minimal-client-result.json`
- `verify-host-server.mjs` / `host-server-verify-result.json` / `host-server-verify.out`
- `browser_probe.mjs` / `browser-probe-final3.json` / `browser-probe-final3.png`
  （另有 `final`/`final2` 历史探测结果，含修复前失败记录）
- `preload-vm-result.json`、`run-logs/`（private-server/local-host 运行日志）
- `local-host-test.out`

**最终意见：host-shim / 无外发 / 本地启动壳契约层面 PASS；`wxfile://` 资产失败已修复，
真实浏览器已自动进入登录流程但受软件 GL 下 GPU/WebGL context 崩溃阻塞，无法显示登录页；
runtime-spike REPORT 已落盘并复核，mini-client 已按共享 codec 更新为 ALL_OK 16。
不能把“最小协议客户端成功”当作浏览器主城验收。**

---

## 2026-12-20 15:45 协调者收尾复核

- `local-host/web/preload.js` 已补 `wxfile:// → blob:` 映射（图片/音频/XHR/fetch 共用；缺失图片返回 1x1 透明 PNG 占位），无头探测不再有 `wxfile://` 失败请求。
- `local-host/web/main.js` 改为直接在 `#GameCanvas` 创建并保留 WebGL 上下文；`require.js` 默认跳过 first-screen splash（`?splash=1` 恢复）。无头软件 GL 下 GPU 进程仍会在 Cocos shader 编译阶段崩溃（SwiftShader 153/161 与 Mesa llvmpipe 均复现），**可视登录页未达成**，结论与 runtime-spike REPORT 一致。
- `integration/verify-dsh/ws_client.mjs`/`frame_sim.mjs` 已按真实 LE/seq/无内层 id 修订；本报告指出的 Medium 已修复。
- 无外发审计仍为 PASS 13/FAIL 0（1 WARN：未知外网 WebSocket 透传）；`local-host/server.js` 默认 backend 为 127.0.0.1:8088。
