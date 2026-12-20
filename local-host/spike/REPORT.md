# 指尖像素城 · runtime-spike REPORT

日期：2026-12-20（Asia/Shanghai）
工作目录：`<server-root>`
负责人：runtime-spike worker

## 0. 结论（TL;DR）

1. **浏览器载体可用，但渲染在无头软件 GL 下不可用。** 本机安装了 Playwright core +
   Chromium headless shell（153.0.8010.12，aarch64），并补了系统库与 Mesa llvmpipe。
   启动壳能把原始客户端加载到：`game.js` → shim → CommonJS require → SystemJS →
   `cc.1f122.js` 引擎 → 场景 `game` → 游戏调用 `SQSDK.login` → XHR
   `ip/addr`、`serversV15`、`notices` → `/api` 反代本地私服。
   **但 GPU 进程/WebGL 上下文在引擎初始化阶段会随机崩溃**（`webglcontextlost`，
   随后所有引擎 shader 编译失败、画面空白），SwiftShader 与 Mesa llvmpipe 都一样；
   因此**没有拿到可视的登录页截图**，也没有在浏览器里完成点击登录。诚实结论：
   这是软件 GL 环境的阻塞，不是 JS 加载或 shim 阻塞。
2. **登录链路有可执行证据。** `local-host/spike/mini-client.mjs` 现在**复用共享 codec**
   （`private-server/src/codec`，字段与帧头均为小端），走通
   `ver.json → ip/addr → serversV15 → notices → WS 10006/10002/10000
   → 10004/11716 → 10005 → 10003`，对 15:21 codec 改小端后新起的私服
   （18188/19101，全新 data-dir）实测 **ALL_OK 16**。证据：`local-host/logs/mini-client-run-le.log`。
   （15:25 的旧记录 ALL_OK 15 是对 15:18 启动的、仍为大端 codec 的旧 8088/9001 进程，
   已作废但保留在 `mini-client-run.log`。）
3. **发现并记录一个跨组契约问题**：真实客户端 CCByte 为小端（`$curEndian=true`），
   C→S 带 1 字节 seq（`[totalLen:u32 LE][id:u16 LE][seq][codec]`），S→C 无内层 id
   （`[totalLen:u32 LE][id:u16 LE][codec]`），C→S 整帧 XOR，S→C 只 XOR 头再对 payload
   做 xorEdge(key,26,32)。当前 private-server 在 15:21 后已按此实现；但
   `integration/verify-dsh/ws_client.mjs`、`frame_sim.mjs` 仍是旧格式（无 seq + S→C 内层
   id + 大端帧头），用 `ws_client.mjs --port 9001` 实测仍 4/4 FAIL。详见 §5.2。

## 1. 环境

- Node v24.22.3，ESM；Linux aarch64（非特权容器环境）
- 磁盘：`<external-storage>` 所在分区约 11GB 可用（安装软件与浏览器下载后仍足够）
- 内存：宿主 16GB，实测运行 Chromium 时 MemAvailable ~4.4GB
- 初始**没有** chromium/chromium-browser/google-chrome/firefox/playwright；
  `~/.cache/ms-playwright` 不存在
- 初始 apt 列表不完整；系统源 `ports.ubuntu.com` 速度一般。为安装浏览器依赖，
  使用清华镜像临时更新 apt（不改系统 sources 文件）：
  ```bash
  cat > /tmp/tuna.list <<'EOF'
  deb https://mirrors.tuna.tsinghua.edu.cn/ubuntu-ports noble main universe
  deb https://mirrors.tuna.tsinghua.edu.cn/ubuntu-ports noble-updates main universe
  deb https://mirrors.tuna.tsinghua.edu.cn/ubuntu-ports noble-security main universe
  EOF
  apt-get update -o Dir::Etc::sourcelist=/tmp/tuna.list -o Dir::Etc::sourceparts=/dev/null
  ```
  → `Fetched 31.2 MB in 6s (5577 kB/s)`。
- 注：Ubuntu 24.04 的 `chromium` 是 snap 过渡包，proot 下不可用（`apt-cache policy chromium`
  为空）；因此走 Playwright 的 chromium-headless-shell zip。

## 2. 浏览器载体调研与安装

### 2.1 安装记录

- 首次在 `<server-root>/local-host` 执行 `npm install playwright-core` 失败：
  `<external-storage>` 是 FUSE，**不支持 symlink**：
  ```
  EACCES: permission denied, symlink '../playwright-core/cli.js' -> '.../node_modules/.bin/playwright-core'
  ```
  之后把工具依赖装到 `<playwright-runtime>`（不改交付目录）：
  ```bash
  mkdir -p <playwright-runtime> && cd <playwright-runtime>
  npm init -y && npm install playwright-core@1.66.1
  # added 1 package in 1s
  ```
- Playwright 默认从 `cdn.playwright.dev` 下载 build 1260 的
  `chromium-headless-shell-ubuntu24.04-arm64.zip`（116MB），速度只有约 100KB/s，
  4 分钟只下到 27MB，后续被放弃。改用 npmmirror 镜像（build 1243，116442984 字节），
  **12.4 秒**下完：
  ```bash
  node --input-type=module -e '...fetch("https://cdn.npmmirror.com/binaries/playwright/builds/chromium/1243/chromium-headless-shell-linux-arm64.zip")...'
  # status 200 116442984 ; done 12.4s 116442984
  ```
  证据：`local-host/logs/playwright-install.log`（慢速 CDN）、
  `local-host/logs/browser-download.log`（镜像 12.4s）。
- 解压到 `<chromium-dir>/headless_shell`（Chromium 153.0.8010.12）。
  最初 `ldd` 缺 18 个库；用 apt 安装：
  ```
  libnss3 libnspr4 libatk1.0-0t64 libatk-bridge2.0-0t64 libcups2t64 libdrm2 libxkbcommon0
  libxcomposite1 libxdamage1 libxfixes3 libxrandr2 libgbm1 libasound2t64 libpango-1.0-0
  libcairo2 libatspi2.0-0 libx11-6 libxcb1 libxext6 libx11-xcb1 libexpat1 libglib2.0-0t64
  libdbus-1-3 libxshmfence1 libxcb-dri3-0
  ```
  → `headless_shell --version` 输出 `Chromium 153.0.8010.12`。
- 软件 WebGL 后端对比：
  - 默认 SwiftShader：`--use-angle=swiftshader --enable-unsafe-swiftshader --ignore-gpu-blocklist`
    → 能创建 WebGL，但游戏引擎启动后同样丢上下文。
  - Mesa llvmpipe（更完整，实测最稳定）：
    ```bash
    apt-get install -y --no-install-recommends libegl1 libgles2 libgl1-mesa-dri libglx-mesa0 libegl-mesa0
    # 启动参数: --use-gl=angle --use-angle=gl-egl
    # env: EGL_PLATFORM=surfaceless LIBGL_ALWAYS_SOFTWARE=1
    ```
    WebGL renderer 变为 `ANGLE (Mesa, llvmpipe (LLVM 20.1.2 128 bits), OpenGL ES 3.2)`。
- 未安装/未使用：snap Chromium、系统默认浏览器（无头环境无法读取其 console）。

### 2.2 启动壳加载到的阶段

以 `node local-host/spike/browser-spike.mjs`（Mesa 后端）和早期 SwiftShader 运行日志为证：

| 阶段 | 结果 |
|---|---|
| HTTP 加载 index/main/preload/require/boot | ✅ |
| `import /shim/index.js` installShim，`window.bl/wx/SQSDK/SQSubscribeSDK` | ✅（`wx===bl`、`GameGlobal===window`、`__isWebviewMain=true`） |
| 同步 XHR + `new Function` 迷你 CommonJS require | ✅（含相对路径 `../`、目录 index、37 SDK 拦截） |
| `settings.ad377.json` 读取（fsUtils.readJsonSync）与 server 改写 | ✅（见 §3） |
| SystemJS + import-map + `application.2e310.js` | ✅（`SystemLoaded=true`） |
| `cc.1f122.js` 引擎、bundle 脚本 | ✅（`ccLoaded=true`） |
| 场景 `game` 加载 | ✅ 最好一次（`scene=game`）；当前多次重跑可能更早失败 |
| 游戏调用 `SQSDK.login` | ✅ 最好一次 `window.__SQHostShim.__logins.length===1` |
| XHR `ip/addr`、`serversV15`、`notices` | ✅ 已重写到 `/api/*`（见 `logs/browser-run-reached-loginflow.log`） |
| 可视登录页 / 点击登录 | ❌ 空白画面（见 §4） |

## 3. 交付实现（local-host）

### 3.1 `local-host/server.js`

- `/` → `web/index.html`；`/web/**`、`/shim/**`、`/spike/**` 静态；
- `/app/**` → `指尖像素城/app/**`；另支持 app 相对路径别名（`/src/...`、
  `/application.2e310.js`、`/wxsp.jpg` 等，因为浏览器页面根是 `/` 而微信小游戏根是 app）；
- `/formal/bilibili/{ver.json,config/**,remote/**,xkbilibilicode.jpg}` →
  `server_root/` 与 `remote/`；`/formal/newwxxk/**` → `external/cdn-dhxk.akbing.com/formal/newwxxk/**`；
  本地找不到时反代 `private-server`（默认 `http://127.0.0.1:8088`）；
- `/api/**` → 反代 private-server（去 `/api` 前缀），用于浏览器内 `xk-cn-reg.akbing.com` 的
  重写；
- 服务时改写 `/src/settings.ad377.json` 的 `server` 为 `http://<当前host>/formal/bilibili/`
  （原文件不改）；
- CORS 全开、Range 支持、`/health` 返回后端健康状态、`/__blocked` 对未镜像外网立即 502；
- 只监听本机（默认 `127.0.0.1:8090`），不主动访问外网。

用法：`cd local-host && node server.js [--port 8090] [--host 127.0.0.1] [--backend http://127.0.0.1:8088]`

### 3.2 `local-host/web/`

- `index.html`：全屏 canvas（`<canvas id="GameCanvas">`）、启动日志覆盖层
  （`?clean=1` 隐藏）、入口 `<script type="module" src="/web/main.js">`。
- `main.js`：`import('/shim/index.js')` → `installShim(...)` → 顺序加载
  `preload.js`、`require.js`、`boot.js`；加载前做 **WebGL 就绪轮询**（最多 15s，直接
  在 `#GameCanvas` 上创建并保留上下文，避免无头 GPU 启动竞态）。支持
  `?skipgame=1` 只装环境、`?splash=1` 恢复原 first-screen。
- `preload.js`（浏览器适配层，执行在 game.js 之前）：
  - `window.GameGlobal=window`、`window.canvas`、`window.__isWebviewMain=true`；
  - **覆盖** shim 的 `bl.getSystemInfoSync/getWindowInfo` 为真实 `innerWidth/innerHeight`
    与当前 `devicePixelRatio`（原始 shim 固定 1080×1920，浏览器会溢出/比例错）；同时修
    `screen.width/height` 使 `game.js` 方向判断与视口一致；
  - 补齐浏览器专用宿主 API（shim 没有的部分）：`wx.loadSubpackage`（本地直接 success）、
    `wx.downloadFile/saveFile` + `getFileSystemManager` 虚拟文件系统、`loadFont`
    （FontFace）、`createInnerAudioContext`/`createVideo`、触摸/鼠标/键盘桥接
    （引擎启动时会复制 `wx` 上可枚举方法，所以必须在加载 cc 前定义）、`onWindowResize`、
    等；
  - 虚拟文件系统：`src/settings.ad377.json` 等包内文件同步 XHR 回退到本地 `/app/`；
    `wxfile://tmp_*`、`wxfile://usr/gamecaches/*` **转成 blob: URL** 供 `<img>`、音频、
    字体加载（verifier 反馈的 86 个 wxfile 失败已修）；
  - 网络重写：XHR/fetch/img/audio/WebSocket：
    `cdn-dhxk.akbing.com/**` → 本机 `/formal/**`；
    `xk-cn-reg.akbing.com/**` → `/api/**`；
    其它未镜像外网 → `/__blocked`（立即失败，零外发）；WebSocket
    `*.akbing.com` → `ws://127.0.0.1:9001`（非本机页面时用页面 host）；
  - shim 缺失时的 bl/SQSDK 最小兜底。
- `require.js`：同步 XHR + `new Function` 迷你 CommonJS；模块内 `./`/`../` 相对当前
  模块目录，无 `./` 前缀按 app 根；解析 `.js`、目录 `index.js`；拦截
  `./37sdk/sdk-MIX-BL-4.6.9` 返回 shim 的本地 SQSDK；`first-screen` 可选 stub
  （默认跳过 splash，`?splash=1` 恢复；仅去掉启动 Logo 动画，不改登录逻辑）。
- `boot.js`：`require('./game.js')`，记录异常到 overlay。

### 3.3 与 host-shim 的衔接

- 使用 host-shim 已交付的 `local-host/shim/index.js`（ESM）并 `installShim()`；
  未修改 shim/**。方案 A 生效：`require('./37sdk/sdk-MIX-BL-4.6.9')` 返回
  `shim.SQSDK`，真实 37 SDK 未求值；`bl.request` 不发起网络。
- 浏览器层只做“宿主 API 补齐 + 视口/文件系统/网络适配”，不覆盖 shim 的业务语义。

## 4. 浏览器失败点（真实证据）

### 4.1 根因：无头软件 GL 下 WebGL 上下文丢失 / GPU 进程崩溃

- SwiftShader 与 Mesa 两种后端下均出现：页面能建立 WebGL，待引擎开始初始化/编译
  shader 时 `webglcontextlost` 触发；随后 `compileShader` 返回 false 且
  `getShaderInfoLog` 为空（Mesa 运行里出现 20 次 shader 编译失败；SwiftShader 运行
  里可见 occlusion/standard/sprite/particle/spine 等全部失败）。
- 探针数据（mesa，`pw-mem.mjs` 临时运行）：`getExtension('WEBGL_lose_context')`
  在 ~1599ms 被引擎探测（仅为能力检测），~2232ms 发生 3 个 `webglcontextlost` 事件；
  这不是我们调用的 loseContext，引擎源码中也无 `loseContext` 调用，判断为
  Chromium GPU 进程在软件驱动下崩溃后重置。
- 同一 issue 表现为随机性：有时到 `first-screen.js` 的简单 shader 就失败，有时能
  加载完场景并跑到 `SQSDK.login`、`serversV15`，随后才丢上下文。
- 尝试过的参数：`--use-angle=swiftshader`、`--use-gl=angle --use-angle=swiftshader-webgl`、
  `--use-gl=swiftshader`、`--disable-gpu`、`--disable-gpu-compositing`、
  `--in-process-gpu`（直接崩溃）、`--single-process`（直接崩溃）、Mesa
  `--use-gl=angle --use-angle=gl-egl`。软件 GL 均无法稳定跑完整渲染。
- 截图：`logs/browser-mesa.png`、`logs/browser-spike.png` 等 5872/5887 字节，
  720×1280 白屏（只有左上角一个破图图标），证实**没有可视的登录页**。
  `browser-spike-summary.json` 记录的当前一次运行：`ccLoaded=true`，但
  `gl.ctxLost>0`、`scene=null`、`logins=[]`；`browser-run-reached-loginflow.log`
  是更早 SwiftShader 运行：已出现 `login/xkprotect` 路径与
  `XHR rewrite ... /serversV15`、`/notices`，同时全部 shader 编译失败。

### 4.2 已修复的加载失败点（按出现顺序）

1. `first-screen` 的 `canvas.getContext('webgl')` 在页面刚加载时瞬态返回 null
   （GPU 进程未就绪）→ 在 `main.js` 加 WebGL 就绪等待，并在 `#GameCanvas` 上预创建。
2. `fsUtils.readJsonSync('src/settings.ad377.json')` 失败
   → 虚拟文件系统对非 `wxfile://` 路径同步 XHR 本地 `/app/<path>` 回退；
   其中同步 XHR 不能设 `responseType`（`InvalidAccessError`），改为
   `overrideMimeType('text/plain; charset=x-user-defined')` + responseText 取字节。
3. verifier 反馈 86 个 `wxfile://tmp_*.bin`、`wxfile://usr/gamecaches/xklcres|xkstres/*.jpg`
   图片/字体加载失败 → `rewriteUrl()` 将 `wxfile://` 解析为内存虚拟文件的 blob URL
   （`preload.js` 中 `W.__xkWxFileUrl`），并带缺失资源的 1×1 PNG / 静音 WAV 占位。
4. `GameGlobal/window.canvas/__isWebviewMain`、`wx===bl`、`Global isBilibili`、
   `SQSDK` 本地化等由 `web/main.js` + `preload.js` 保证。

## 5. mini-client（登录链路可执行证据）

### 5.1 运行与结果

```bash
cd <server-root>
node local-host/server.js --port 8090 &          # 可选；mini-client 检查静态/ver.json
cd private-server && node src/main.js &          # 8088 / 9001
cd <server-root>
# 15:21 后 codec 已改小端；必须对新进程测。这里用全新 data-dir 的独立实例：
cd private-server && node src/main.js --http-port 18188 --ws-port 19101 --data-dir /tmp/xk-mini-data --host 127.0.0.1 &
cd <server-root>
node local-host/spike/mini-client.mjs --http 18188 --ws 19101 --static 8090
# 或自己新起一个默认/其它端口的私服后：
node local-host/spike/mini-client.mjs --http 8088 --ws 9001
```

实测输出（完整保存在 `local-host/logs/mini-client-run-le.log`，退出码 0）：

```
PASS  private-server /health
PASS  GET /formal/bilibili/ver.json chkVer=""
PASS  local-host /health
PASS  GET /ip/addr
PASS  POST /serversV15
PASS  服务器条目可用 → h=127.0.0.1 port=9001 isWss=false state=0
PASS  POST /notices
PASS  WS 已连接
PASS  首包 10006
PASS  10002 心跳回包
PASS  10000 登录成功
PASS  10004 创建角色
PASS  11716 角色命名确认
PASS  10005 进入角色
PASS  10003 GAME 状态回包
PASS  进入主城（GAME 状态 10003 已应答）
首屏 S2C：6 条，id=[10006,10002,10000,10004,11716,10005]（10003 已被 waitFor 消费）
ALL_OK 16
```

说明：`mini-client.mjs` 是 Node 最小客户端，不加载 Cocos；它验证的是“私服 HTTP 签名
接口 + WS 登录/选角/进主城”链路，与浏览器渲染失败相互独立。若 private-server 未启动，
会用 `--wait-ms` 轮询 `/health` 并在超时后如实 FAIL。
**时效注意**：旧 `mini-client-run.log` 的 ALL_OK 15 是在 15:21 codec 改小端之前、
对 15:18 启动的旧 8088 进程测得的；旧进程仍加载着大端 codec，所以那次通过不代表新代码。
现已把 mini-client 的帧函数替换为 `import { loadProtocol, encodeFields, decodeFields,
buildCSFrame, parseSCFrame } from "../../private-server/src/codec/index.js"`（共享 codec，
自动跟随小端/帧格式修正），见上面的 ALL_OK 16。

### 5.2 帧格式发现（需 integration/verifier 修正）

对比三处源码后确认：

- 真实客户端 `app/cocos-js/cc.1f122.js`：
  - `<` 端序：`CCByte` 构造 `$curEndian=!0`（`true` 即小端），setUInt/setUShort 等
    直接把它作为 DataView 的 littleEndian 参数 → **totalLen/id 与所有字段都是小端**；
  - `outDatas`（约 1491917 字节处）：`c = codecLen + 3; setUInt(c); setUShort(id);
    setByte(useIdx); setBytes(codec);` → **C→S 帧为 `[totalLen:u32 LE][id:u16 LE][seq:u8][codec]`**，
    总长 `= codecLen + 3`，整帧 `encodeByKey(key,32,32)`；
  - `checkDatas`：`totalLen=getDeUInt(key)`、`id=getDeUShort(key)`、`n=totalLen-2`，
    取 n 字节后仅 `encodeByKey(key,26,32)`，然后按字段表从 payload 第 0 字节解，
    **S→C 没有内层 id 前缀**；首包用初始 key=1 解出 s2e3q/k2e3y，之后 key=22。
- 当前 private-server（15:21 起）：`codec/index.js` 已改为小端；`parseCSFrame` 读
  `totalLen/id/seq`、payload 从偏移 7 开始，`buildSCFrame` 为
  `[totalLen:u32 LE=2+codecLen][id:u16 LE][codec]`，无内层 id —— 与真实客户端一致。
- `integration/verify-dsh/ws_client.mjs`（以及 `frame_sim.mjs` 的 buildCS/parseSC）：
  仍为大端帧头、C→S 无 seq（`[len][id][codec]`，且短帧首尾各 XOR 一次相互抵消）、
  S→C 假设有内层 id 并 strip 2 字节 —— **与当前真实客户端/私服不一致**。

实测命令与结果：
```bash
node integration/verify-dsh/ws_client.mjs --port 9001
# FAIL A5 / A6a / A6b / A6c ; FAILED 4/4
# 证据: local-host/logs/ws_client-integration-mismatch.log
```
本 worker 的 `mini-client.mjs` 已改为直接复用 `private-server/src/codec` 的
`loadProtocol/encodeFields/decodeFields/buildCSFrame/parseSCFrame`（共享 codec，自动小端），
对新起的 18188/19101（全新 data-dir）实测 **ALL_OK 16**；此前手写的大端帧函数只对 15:18 启动的旧进程
通过（ALL_OK 15），已弃用。建议 verifier 同样把 `integration/verify-dsh/ws_client.mjs`
与 `frame_sim.mjs` 的帧函数改为 import 共享 codec（或至少改小端 + seq + 去内层 id），
否则其“握手实测”会与当前私服/真实客户端错位。

## 6. 复现命令

```bash
# 1) local-host + private-server
cd <server-root>/local-host && node server.js --port 8090 &
cd <server-root>/private-server && node src/main.js &
# 2) 登录链路证据
cd <server-root> && node local-host/spike/mini-client.mjs
# 3) 浏览器 spike（需 <playwright-runtime> + <chromium-dir> 工具链）
node local-host/spike/browser-spike.mjs --wait 22000
# 或单个参数:
node local-host/spike/browser-spike.mjs --url 'http://127.0.0.1:8090/?clean=1&splash=1'
# 4) 逐层调试页:
#    /?skipgame=1 只装 shim+preload+require
#    /?splash=1   保留原始 first-screen.js
```

浏览器工具链期望路径（可用环境变量覆盖）：
`XK_PLAYWRIGHT=<playwright-runtime>/node_modules/playwright-core`、
`XK_CHROME=<chromium-dir>/headless_shell`。
`XK_BROWSER_GL` 默认 `mesa`（`--use-gl=angle --use-angle=gl-egl` +
`EGL_PLATFORM=surfaceless LIBGL_ALWAYS_SOFTWARE=1`），`swiftshader` 可切换。
server 侧不依赖 playwright。

## 7. 缺口与下一步

1. **可视登录页未达成**：需要真实硬件 GL 的载体（支持硬件 GL 的移动端浏览器 打开
   `http://<lan-ip-or-127.0.0.1>:8090/`，或带显示设备的桌面 Chromium）。当前
   headless 软件 GL 在引擎 shader 初始化时 GPU 进程崩溃；这不是 JS/登录链路的失败。
   下一步：
   - 在移动端浏览器 打开本机 8090（页面只访问本机，断网可运行）验证登录页与点击；
   - 或给 Chromium 使用硬件 EGL/GLES（`/dev/dri` 或 X/Wayland），避开 llvmpipe/SwiftShader；
   - 若仍崩溃，抓 Chromium `--enable-logging=stderr --v=1` 的 GPU 进程崩溃堆栈定位
     是哪个 shader/GL 调用。
2. **浏览器内点击登录未验证**：仅观察到游戏逻辑自动调用 `SQSDK.login`、拉取服务器
   列表；登录页 UI 的交互（本地账号登录按钮、选服）未在浏览器完成。登录协议链路由
   mini-client 的 ALL_OK 16 证明（15:21 小端 codec 之后，对 18188/19101 全新实例）。
3. **音频/字体/部分资源**：wxfile→blob 映射已加，但 headless 渲染失败使图片/音频/
   字体实际显示未做视觉验证；字体加载走 FontFace，音频走 `HTMLAudioElement`，仍需
   真浏览器确认。
4. **本地账号在浏览器内的最终入城**：浏览器未能稳定渲染；若需“断网下浏览器点登录并
   进主城”的完整证据，需要人工在移动端浏览器 上点一次并截图（页面已可服务）。
5. **mini-client 的范围**：验证到 10005→10003 与首屏 S2C（10006/10002/10000/10005/
   10003 共 5 条），未覆盖主城内后续业务协议（由 systems 组补齐）；`10003` 是服务端
   在进入角色后主动推送，`c1tos2` 无此 C→S 表。
6. **依赖说明**：浏览器工具链装在 `<playwright-runtime>`、`<chromium-dir>`，不属于
   交付仓库；`local-host/package.json` 没有也无法在 FUSE 上安装 node_modules（symlink
   失败），复跑需按 §2 准备。

## 8. 改动文件清单（本 worker 范围）

- `local-host/server.js`（新增）
- `local-host/web/index.html`、`web/main.js`、`web/preload.js`、`web/require.js`、`web/boot.js`（新增）
- `local-host/spike/mini-client.mjs`（新增；帧编解码复用 private-server/src/codec 共享 codec）
- `local-host/spike/browser-spike.mjs`（新增）
- `local-host/spike/REPORT.md`（本文件）
- `local-host/spike/gltest.html`、`gltest2.html`（调试用最小 WebGL 测试页）
- `local-host/package.json`（新增，仅 name/scripts，无依赖）
- 证据：`local-host/logs/` 下
  `mini-client-run-le.log`（codec 改小端后，ALL_OK 16）、`mini-client-run.log`
  （旧大端进程，ALL_OK 15，作废）、`browser-spike.log`、`browser-spike-summary.json`、
  `browser-spike.png`、`browser-spike-splash.log/png`、`browser-mesa.png`、
  `browser-run-reached-loginflow.log`、`ws_client-integration-mismatch.log`、
  `playwright-install.log`、`browser-download.log`、`server.log`

未修改：`指尖像素城/**`（原客户端镜像）、`private-server/**`、`local-host/shim/**`
（host-shim 交付物，只读引用）、`integration/**`。
（注：`web/preload.js`、`web/require.js`、`web/main.js` 在开发过程中有 verifier/lead
的协作写入：wxfile blob 映射、first-screen 可选 stub、WebGL 预创建；本报告按最终
落盘状态记录，并以本 worker 实测为准。）
