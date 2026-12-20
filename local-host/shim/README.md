# local-host/shim — 指尖像素城本地宿主 shim（方案 A）

替换 `window.SQSDK`（真实 37 SDK 完全不加载），并提供整套 B站小游戏宿主 API：

- `bl` / `wx`（同一对象）：系统信息、启动参数、生命周期、存储、更新、弹窗、分享、
  广告、客服、游戏圈、剪贴板、登录、充值/订阅 stub 等。
- `SQSDK`：`init` / `getCpParams` / `login` 按契约返回固定本地数据；其余方法（包括
  缺失方法，经 Proxy 兜底）回调成功并容忍无回调。
- `SQSubscribeSDK`：`init` / `showSubscribe` 返回 `code:0`。
- 全局：`isBilibili`、`sdkObj`（缺失时兜底）、`bclfdayin`、`xknetprint`。

## 浏览器 / 宿主启动壳用法

```js
import { installShim } from '/shim/index.js';

const shim = installShim({
  window,                       // 浏览器里就是 globalThis
  localStorage: window.localStorage,
  location: window.location,
  log: (...args) => console.log(...args),
});
```

在加载 `app/gamebridge.js` **之前** 调用。`installShim` 会安装到
`window` 与 `globalThis`，并在 `window.__SQHostShim` 暴露 shim 实例。

宿主启用后可用 `shim.emitShow({scene: 1001})` / `shim.emitHide()` 触发已注册的
`bl.onShow` / `bl.onHide` 回调（`bl.onShow` 不会自动立即回调，避免提前触发游戏逻辑）。

方案 A 推荐同时让加载器拦截 `require("./37sdk/sdk-MIX-BL-4.6.9")`，返回
`shim.SQSDK`（这样真实 37 SDK 根本不会被求值）。即使加载器没有拦截，
`installShim` 默认用 getter/setter 保护 `window.SQSDK`：`gamebridge.js` 顶层对真实
37 SDK 的赋值会被忽略，本地 `SQSDK` 仍然有效。可用 `protectSQSDK:false` 关闭保护。

## 关键契约

- `bl.getSystemInfoSync()`：含 `statusBarHeight / screenHeight / screenWidth /
  windowWidth / windowHeight / platform / system / brand / model / SDKVersion /
  safeArea.bottom`，`SDKVersion = "4.0.0"`，`platform = "android"`。
- `bl.getLaunchOptionsSync()`：`{query:{}, scene:1001, path:'', ...}`。
- `SQSDK.login(info, ok, fail)` 回调：
  `{uid:"100001", token:"local-token-100001", pid:"823", gid:"1023513",
  openid:"open-100001", user:{uid:"100001"}}`。
- `SQSDK.getCpParams(params, cb)` 回调 `{state:0, data:{region_id:1}}`。
- `bl.login(opts)` 回调 `{code:0, data:{uid, token}}`，不外发。
- `bl.request(opts)`：任何 URL 都只本地成功，返回
  `{data:{state:0,msg:"ok"}, statusCode:200, header:{}}`，绝不 `fetch` /
  `XMLHttpRequest`；每次请求的 `{url, method, category, ts}` 记入
  `shim.__requests`（同时可经 `window.__SQHostShim.__requests` 读取）。

## 测试

```bash
cd <server-root>
node --test local-host/test/shim.test.mjs
```

测试覆盖回调 shape、存储、网络零触发、SQSDK/SQSubscribeSDK，以及在 `vm` 中加载真实
`指尖像素城/app/gamebridge.js`（拦截 `require` 为本地 `SQSDK`）并验证顶层不报错。
