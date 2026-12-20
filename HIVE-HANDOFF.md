# 指尖像素城本地私服 · 蜂巢交接文档

交接时间：2026-12-20（Asia/Shanghai）；最近更新：2026-12-20 21:45
工作目录：`<server-root>`
游戏资源目录：`<game-root>`

## 0. 任务目标与分工边界

目标：在本地实现一套可运行的《指尖像素城》私服 / 离线运行环境，包括：

1. 完整实现游戏业务后端（HTTP 接口、WebSocket 游戏服、账号/会话/角色/存档及全部客户端业务协议）。
2. 接管游戏运行必需的 B站宿主服务：至少包括本地登录/账号、`bl.*` 需要的宿主 API、必要的 B站基础库接口。
3. 部分上报功能做占位：直接返回成功，不实际外发。
4. 最终交付：可运行的服务端、客户端启动/补丁方式、启动脚本、协议/接口覆盖矩阵、测试证据和使用文档。

蜂巢（dsh-go Hive）本身只是多席位房间：Antigravity、Pi、DSH 三个席位协作。**10+ 个 Gemini Helium 子代理不是 dsh-go 的子代理，而是 Antigravity 席位用自己的 `native_swarm` 技能打开的原生蜂群**。本任务请 Antigravity 席位担任蜂群协调者，不要在协调者里自己写大量业务代码。

## 1. 开工前必须先确认 CDN 完整性

在 `<game-root>` 下执行：

```bash
sha256sum -c SHA256SUMS.txt --quiet && echo SHA256_OK
python3 tools/pull_remote.py verify
find remote -type f | wc -l
find server_root -type f | wc -l
```

预期：

- `SHA256_OK`
- `native 15103 / 15103`，`imports_missing 0`，`configs_missing 0`，字节数 `1300700276`
- `remote/`：15118 个文件（5 个 config + 10 个 import + 15103 个 native）
- `server_root/`：199 个文件（197 个 `config/*.bin` + `ver.json` + `xkbilibilicode.jpg`）
- `SHA256SUMS.txt` 最近一次全量校验结果为 ALL OK。

若验证失败，先用 `python3 tools/pull_remote.py download` / `python3 tools/pull_server_root.py` 续传后再开发；不要跳过这一步。

## 2. 已交付的资产（不要重做，也不要覆盖原始镜像）

### 2.1 本地 B站缓存/客户端展开包

`指尖像素城/app/`：展开后的主包、`game`/`src` 子包及运行时壳，共 86 个文件。
`指尖像素城/AppData/`：B站本地游戏缓存和 `cacheList.json`（361 个文件）。
`指尖像素城/appsStorage/`：本地键值存储（10 个文件）。
合计 457 个文件，已用源端 SHA256 清单逐文件校验。

### 2.2 Cocos remote bundle 镜像

`指尖像素城/remote/`：

- 5 个 bundle：`main`、`xklcres`、`xkstres`、`xkedit`、`bcpzdir`
- 版本：main `71f58`、xklcres `9380b`、xkstres `825e5`、xkedit `44f05`、bcpzdir `00a64`
- 15118 个文件、1,300,700,276 字节；`native 15103/15103`、`import 10/10`、`config 5/5`、下载错误 0
- 所有图片格式已按 import 的 `fmt` 抓全：astc 5715、png 5766、jpg 140；另有 atlas 1151、bin 1353、mp3 977、ttf 1
- 303 个 `cc.SpriteAtlas` 仅有 import 记录，没有 native 文件；其关联纹理已作为独立 ImageAsset 包含在内
- xkedit 的 197 个重定向资源已核对，全部存在于 xklcres 计划中

### 2.3 CDN 根目录运行期文件

`指尖像素城/server_root/`：199 个文件、36,648,919 字节。

- `ver.json`：42 字节，当前内容 `{"chkVer":"","lgpri":1,"tasteVer":""}`
- `config/*.bin`：197 个、36,254,354 字节
  - 当前引擎 `cc.sys.isNative=false`，`bc1cconfmgr.ts` 会从 `/formal/bilibili/config/<name>.bin` 加载
  - 使用 `CCByte.getUTF8OfKey(4648)` 解密，明文为 JSON
  - 与 `remote/bcpzdir` 内的本地旧副本对比：190 个相同，7 个服务器端已更新：
    `c4h5arge_cfg`、`g4i5ft_cfg`、`a4c5tivity_gift_cfg`、`g4e5ar_cfg`、`yy_gold_stone_cfg`、`yy_wish_recruit_cfg`、`yy_hero_token_new_cfg`
  - 后端应优先使用 `server_root/config/`，不要只用 bcpzdir
  - 配置名单来自 `bc1cngamecfg.ts` 的 `bc1cngamecfg`（197 条、195 个唯一名）和 `bc1cnbegincfg`（2 条：`l4a5nguage_cfg`、`s4e5rver_cfg`），全量计划在 `_meta/server-root-plan.json`
- `xkbilibilicode.jpg`：394,523 字节（客服二维码，可保留）

### 2.4 外部静态文件

`指尖像素城/external/`：9 个文件、6,298,518 字节，包含：

- `cdn-dhxk.akbing.com/formal/newwxxk/xkclubimg.png`（游戏圈按钮图）
- 5 张 `imgcs.s98s2.com` 图片（分享/弹窗）
- `activity.hdslb.com/.../vconsole.min.js`
- `i0.hdslb.com/.../5097...zip`（game 子包）和 `25e8...zip`（src 子包），MD5 已与 `app/game.json` 核对一致
- `i.hd-r.cn` 分享图未取得（404）

### 2.5 关键分析产物

- `指尖像素城/OFFLINE-SERVICES.md`：完整外部服务分析，**所有蜂群成员先读**
- `指尖像素城/_meta/xkpro.decoded.json`：解密后的 WebSocket 协议表（663 KB）
- `指尖像素城/_meta/sdk-api-map.json`：37 SDK 62 个 API 常量到 URL 的映射
- `指尖像素城/_meta/final-summary.json`、`_meta/verify-summary.json`
- `指尖像素城/_meta/external-urls.txt`：代码中所有 URL
- `指尖像素城/_meta/remote-plan.json`：15103 个 native 目标的 URL→本地路径计划
- `指尖像素城/README.md`：资源说明

### 2.6 完整性校验记录

- 本地展开包 457 文件 SHA256 全部一致
- 主包安装清单 59 条 SHA1/LENGTH 全部一致
- game/src 两个原始 zip MD5 与 `game.json` 一致，解压文件与 `app/` 逐字节一致
- `remote` 全量完整，error 0
- `server_root` 199/199，197 个配置全部可解密为 JSON
- 根目录 `SHA256SUMS.txt` 已覆盖新增的 remote、server_root、external、tools 和文档；最近一次 `sha256sum -c` 全部通过

## 3. 游戏运行环境与关键配置

- 引擎：Cocos Creator 3.4.1，`settings.platform = wechatgame`
- 引擎 JS `cc.1f122.js` 中 `cc.sys.isNative` 固定为 `false`，因此走非原生配置路径
- `app/src/settings.ad377.json`：
  - `server`: `https://cdn-dhxk.akbing.com/formal/bilibili/`
  - `remoteBundles`: `["main","xklcres","bcpzdir","xkedit","xkstres"]`
  - `bundleVers`: 见上
- `app/src/bundle-scripts/main/index.71f58.js` 是 10.4 MB 的 SystemJS 包，游戏逻辑全部在这里；模块名可在 `chunks:///_virtual/...` 中找到
- 平台入口是 `XkBilibiliPf`（`xkbilibilipf.ts`）；游戏通过 `app/gamebridge.js` 设置 `window.SQSDK` 和 `globalThis.sdkObj`
- B站宿主基础库：`app/smallappGame/base_game/_base/shell.game.js`、`shell.game.opendata.js`
- 37 SDK：`app/37sdk/sdk-MIX-BL-4.6.9.js`，全量 HTTP 经 `bl.request`（B站 adapter 的 `we.request`）
- 游戏包版本 `1.3.1046000003`，逻辑版本 `BC1CN_VER=1.3.46`

### 3.1 `ver.json` 开关的坑

- 当前 `chkVer=""`：`isCheck=false`，配置来自 `/formal/bilibili/config/`，服务器列表调用 `serversV15`
- 如果 `chkVer` 改为 `1.3.46`：`isCheck=true`，配置路径改为 `/formal/bilibili/check/config/`，且 `bc1fsfww=false`，服务器列表改走本地 fallback（B站 fallback 为 `xkminirelease_1`）
- 本地快照的 `l4a5nguage_cfg` / `s4e5rver_cfg` 在 `server_root/config/` 中；`s4e5rver_cfg` 数据和本地 fallback 服务器配置相关
- 不要在没有确认的情况下修改这些开关

### 3.2 Antigravity / 模型

- 本机 `agy` 可用，版本 1.6.1（`/usr/local/bin/agy`，347 MB）
- `agy models` 可用模型包括：
  - `gemini-helium-high`、`gemini-helium-xhigh`、`gemini-helium-medium`、`gemini-helium-low`
  - `gemini-4-neon-*`、`gemini-4-carbon-*`、`gemini-4-hydrogen-*`、`gemini-pro-orchestrator*`、Claude Opus/Sonnet 5.5
- **没有 `gemini-4-helium` 这个精确 ID**；用户说的 “Gemini 4 Helium” 应对应 `gemini-helium-xhigh`（优先）或 `gemini-helium-high`
- Antigravity 的 `swarm` 插件已启用（`<tool-config>/config.json` 中 `plugins.swarm.enabled=true`）
- 内置技能在 `<agent-skills>/`，包括 `native_swarm`、`native_swarm_coordination`、`native_swarm_sizing`、`swarm_monitor`、`swarm_narrator`
- `native_swarm` 技能是手动触发型（`disable-model-invocation: true`），启动提示词里需要明确让 Antigravity 加载/使用 `native_swarm`
- 协调者只负责分配、看板、验收；业务代码交给 worker 写
- 模型配额：`agy usage` 可查；Gemini 周限额和 5 小时限额会消耗较快

## 4. 外部依赖核心清单

完整细节在 `指尖像素城/OFFLINE-SERVICES.md`。下面只列实现时必须知道的部分。

### 4.1 游戏静态服务

- `https://cdn-dhxk.akbing.com/formal/bilibili/remote/...`：remote bundle（已镜像）
- `https://cdn-dhxk.akbing.com/formal/bilibili/ver.json`：版本检查
- `https://cdn-dhxk.akbing.com/formal/bilibili/config/<name>.bin`：197 个配置表
- `https://cdn-dhxk.akbing.com/formal/bilibili/xkbilibilicode.jpg`
- `https://cdn-dhxk.akbing.com/formal/newwxxk/xkclubimg.png`
- `http://i0.hdslb.com/bfs/mall/mall/...zip`：两个子包原始 zip（安装期）

本地静态服务需要把：
- `remote/` 映射到 `/formal/bilibili/remote/`
- `server_root/ver.json` 映射到 `/formal/bilibili/ver.json`
- `server_root/config/` 映射到 `/formal/bilibili/config/`
- `server_root/xkbilibilicode.jpg` 映射到 `/formal/bilibili/xkbilibilicode.jpg`
- `external/cdn-dhxk.akbing.com/formal/newwxxk/xkclubimg.png` 映射到 `/formal/newwxxk/xkclubimg.png`

### 4.2 游戏业务 HTTP（xk-cn-reg.akbing.com）

- `POST https://xk-cn-reg.akbing.com/serversV15?=<ms>`
  - JSON：`channel`, `account`, `ext:""`, `date_time`, `sign`, `tdchannel`
  - `sign = md5(channel + date_time + account + seriKey)`
  - 响应供 `xkfRecvSers` 读取：`pld`、`wss`、`wh`、`ms`、`ds[]`
  - 建议本地返回：`{"data":{"ds":[{...本地服务器...}],"wss":0,"wh":0,"ms":{},"pld":[]}}`（具体外层结构按 `bc1fSerCallBack` 解析 `JSON.parse(r).data`）
- `POST https://xk-cn-reg.akbing.com/notices?=<ms>`
  - JSON：`date_time`, `channel`, `lang:"cn"`, `account`, `sid`, `pf`, `sign`
  - `sign = md5(channel + date_time + account + seriKey)`
  - 响应：`{"data":[ {auto_push, custom, cont, level, tags}, ... ]}`
- `GET https://xk-cn-reg.akbing.com/ip/addr?date_time=<ms>&sign=<md5(ms+seriKey)>`
  - 响应：`{"data":{"city_name":"...","region_name":"...","country_name":"..."}}`
- `seriKey`：`t63m28VK1kypccnnD43qwYb2m`（`basepf.ts`）
- 这些请求由引擎 `GHttpManage`/XHR 发起，不是通过 `bl.request`；离线需要本地 HTTP 服务器 + 客户端 hostname 重写/请求拦截
- 请求的 `channel`、`account` 来自登录与启动参数；本地可以选固定值

### 4.3 WebSocket 游戏服

- 服务器条目字段：`pf`, `sid`, `sn`, `h`, `port`, `state`, `isWss`, `ot` 等；`h` 可包含路径
- B站 fallback：`xk-cn-websocket.akbing.com/xkminirelease_1`，`port:0`，`isWss:true`
- `lgctrl.ts` 的 `xkfStartInGame`：
  - `o.setBaseInfo(t.h, t.port)`
  - `sys.isNative=false` → `wss = t.isWss || currPf.bc1fsfwss`
  - 本地服务器列表建议返回 `wss:0` 且条目 `isWss:false`，让客户端走 `ws://` 本地端口
- `cc.1f122.js` 的 `GNetWork` 是实际实现：
  - 连接：`new WebSocket("ws(s)://" + host + (port?":"+port:""))`
  - 首包：服务端 `10006` `{s2e3q:uint8, k2e3y:uint8}` 设置 XOR/序号参数
  - 客户端发 `10002` 心跳，再发 `10000` 登录
  - 之后 `10004` 创建角色 / `10005` 进入角色（`p2l3ayer_id`）
  - 帧格式和压缩/解密参考 `GNetWork.inServer/outDatas/checkDatas`；不要凭猜测实现，务必按 `CCByte`、`GNetwork.compress/decompress` 源码做 codec 测试
- `10000` C→S 字段：`p2l3atform`, `s2e3rver_id`, `a2c3count`, `c2h3annel`, `t2i3mestamp`, `t2o3ken`, `c2l3ient_ver`, `j2s3on`, `c2o3okie`
- `j2s3on` 内含 OS、客户端版本、分享参数、`client_id`、`pid`、`gid`、`goodShow`、`location`、登录参数等
- `10000` S→C：`c2o3de`, `m2s3g`, `p2l3ayer_list[]`, `c2l3ient_ver`, `a2c3count`, `c2o3okie`, `open_time`
- 角色列表项字段：`p2l3ayer_id(int64)`, `n2a3me`, `s2e3x(int8)`, `l2e3vel(int32)`, `r2e3g_time(int32)`
- `10004` S→C：`c2o3de`, `m2s3g`, `p2l3ayer_id`, `n2a3me`, `s2e3x`, `l2e3vel`, `r2e3g_time`
- `10005` S→C：`c2o3de`, `m2s3g`；`10005` C→S：`p2l3ayer_id`
- 协议表：`_meta/xkpro.decoded.json`，`c1tos2` 1502 条、`s1toc2` 1634 条；这是**全部业务协议**，完整离线游玩需要服务端覆盖，不可把“能进登录页”当完成
- 协议字段名中的数字是混淆后的固定名字，原样使用

### 4.4 B站宿主服务（客户端侧）

`app/gamebridge.js` 负责把 `window.SQSDK` 和 `sdkObj` 提供给游戏；当前它直接调用 B站 `bl`。需要本地宿主 shim 接管的至少包括：

`bl.getSystemInfoSync`, `bl.getWindowInfo`, `bl.getLaunchOptionsSync`, `bl.setKeepScreenOn`, `bl.onShow`, `bl.getUpdateManager`, `bl.showModal`, `bl.restartMiniProgram`, `bl.exitMiniProgram`, `bl.navigateToMiniProgram`, `bl.openCustomerServiceConversation`, `bl.createGameClubButton`, `bl.setClipboardData`, `bl.reportScene`, `bl.navigateToScene`, `bl.checkScene`, `bl.login`, `bl.request`, `bl.setStorage`, `bl.getStorage`, `bl.getStorageSync`, `bl.checkSession`, `bl.getSetting`, `bl.showToast`, `bl.createRewardedVideoAd`, `bl.shareAppMessage`, `bl.showShareMenu`, `bl.onShareAppMessage`, `bl.requestRecharge`, `bl.requestSubscribeMessage`, `bl.checkShortcut`, `bl.addShortcut`, `bl.getSystemInfo`, `bl.onShareAppMessage`, `bl.getUpdateManager` 等。

同时要提供兼容的全局：

- `globalThis.isBilibili = true`
- 平台选择为 `XK_BILIBILI`（让 `XkBilibiliPf` 生效）
- `bl`、`wx`（`wx.loadSubpackage`、`wx.onMemoryWarning`、`wx.triggerGC`、`wx.getSystemInfoSync`、`wx.login` 等）
- `sdkObj`（`gamebridge.js` 自己定义；如果需要绕过 B站，要给 `bl` 提供全部本地 stubs）
- `globalThis.SQSubscribeSDK`（游戏有引用但当前包内未定义；建议提供无操作/成功 stub，避免订阅功能报错）

### 4.5 B站基础库中的外部 URL（可选，按实际调用处理）

- 预登录：`https://miniapp.bilibili.com/api/applet/pre/login`（`bl.login` 且 launch query 有 `shareActivityId` 时）
- 云存档：`/api/cloud/insert`、`/api/cloud/user`、`/api/cloud/user/all`、`/api/cloud/user/following`
- 邀请/活动：`/api/activity/vip/user/receive`、`/api/activity/vip/user/activity/list`、`/api/activity/vip/user/activity/detail`、`/api/activity/pendant/user/receive`、`/api/applet/share_invitee/count`、`/list`
- 角色/审核：`/api/miniapp/cp_role/add`、`/api/miniapp/censor`
- 客服/分享 H5：`https://app.biligame.com/mini-games/kefu/index.html?...`、`https://app.biligame.com/minigame/share/...`
- 旧版 onShow 游玩上报：`https://line3-h5-mobile-api.biligame.com/game/center/h5/user/played/smallgame/report/v2`

本游戏主逻辑未见直接调用云存档/审核/VIP 活动等，所以可先只实现实际命中的 `bl` 方法；若出现调用，一律本地返回成功/空数据。

### 4.6 37 SDK 服务

`XkBilibiliPf` 通过 `SQMiniGameSDK` 调用 `window.SQSDK`；37 SDK 的 B站 adapter (`env:"BL"`) 里 `login` 调 `bl.login`，`request` 调 `bl.request`。其主流程触点：

- `https://pvt-api.8rn4u.com/h5verify/ptoken`：37 登录校验，在 `bl.login` 后
- `https://game-api.8rn4u.com/api/v1/h5/adverts/cp_params`：`getCpParams`，回调需 `{state:0,data:{region_id:...}}`（`xkfRecvCpParams` 读此结构）
- `https://m-api.8rn4u.com/h5sdk/enter`、`https://report-api.8rn4u.com/createrole`、`https://report-api.8rn4u.com/roleaction`、`https://m-api.8rn4u.com/h5sdk/levelUp`
- `https://sdk-api.8rn4u.com/api/minigame-service/v1/engine_popup/trigger`：`SQSDK.login` 成功后自动发 `scene:"login_after"`；还有 `engine_popup/detail`
- `https://atj-api.8rn4u.com/minigame/shareReport`：登录带 `shareuid` 时
- 其它上报/支付/福利/聊天/订阅/分析端点见 `_meta/sdk-api-map.json` 和 `OFFLINE-SERVICES.md`

实现建议（二选一，优先 A）：

A. **本地 `bl` + 本地 `SQSDK` shim**：直接替换 `window.SQSDK`，让 `XkBilibiliPf` 走本地账号登录。`SQMiniGameSDK` 需要的逻辑全部本地返回成功，所有 37/上报/支付无需真实调用。需要兼容 `XkBilibiliPf.xkfNativeSdkLged`：登录回调的 `data` 会被读 `uid`、`token`、`pid`、`gid`；具体对象形态要对照 `SQMiniGameSDK.ts` 和 `xkbilibilipf.ts` 调整。`SQMGUI.Configure` 也会传入 `window.SQSDK`，必须提供可用 stub。
B. **保留真实 37 SDK，只 mock `bl`**：本地 `bl.login` 返回 B站风格登录数据，`bl.request` 按 URL 路由所有 37 接口并返回成功。此方案需要精确满足 SDK 的签名/回调契约，复杂一些。

无论选哪个，**上报类（`tj-sdk-web-service.8rn4u.com`、`adv-cbk-api-service.8rn4u.com`、`bugless`、`mg-api.37.com.cn`、`ta.shan-yu-tech.com`、`hw-tashushu-data.37hwin.com`）一律直接 success/空数据，不实际外发**。

### 4.7 非 B站分支

`nativepf.ts`、`xkiospf.ts`、`xkwxpf.ts`、`insidepf.ts`、`stablepf.ts`、`xkadpf.ts`、`lgmdl.ts` 里有其它平台的 URL（例如 `sg-websocket.jiuyaowangluo.com`、`sg-hkt-websocket.coolgame.com.tw`、`xk-test-srv.akbing.com`、`sg-agent-test.postarlight.com:88`、`game/verify/token`、`share/xkshareimg.jpg`、`xkver.manifest`、`patch/` 等）。这些不在当前 B站平台 `XkBilibiliPf` 主流程中；做通用兼容时再处理。不要为了它们扩大第一阶段范围。

## 5. 推荐实现架构与目录

不要在 `指尖像素城/` 原目录里直接改客户端文件；保持原始镜像可复核。新工作放在：

```
<server-root>/
  private-server/        # Node/TS 服务端：HTTP + WS + 协议 + 持久化
  local-host/            # B站宿主 shim / 独立浏览器或 WebView 启动器
  client-patched/        # 需要时复制客户端并做最小 patch（或 patch 脚本）
  integration/           # 端到端启动脚本、抓包/日志、验收脚本
```

建议 Node.js 24 + TypeScript/JavaScript（已安装 node/npm/pnpm），WebSocket 用 `ws`（或等价库），HTTP 用 node http/express。持久化可先用 JSON/SQLite，最少保证账号、角色、背包、货币、任务、公会/活动等能重启恢复。

### 5.1 服务端关键组件

1. **Codec**：从 `_meta/xkpro.decoded.json` 生成 pack/unpack；支持所有 type；按 `GNetWork` 真实帧格式、XOR key/序号、压缩逻辑实现，并编写双向测试。
2. **WebSocket 网关**：握手 `10006`→`10002`→`10000`→`10004`/`10005`，会话、心跳、断线/重连、账号绑定。
3. **HTTP 网关**：`ver.json`、`ip/addr`、`serversV15`、`notices` 及本地静态路由；MD5 签名；返回 `wss:0`/`isWss:false` 的本地服务器。
4. **配置系统**：解码 `server_root/config/*.bin`（key 4648）为运行时数据；按 `bc1cngamecfg` 的 197 个表名建立索引/类型校验。
5. **账号/角色/会话/存档**：本地账号生成、uid/token、角色列表、创建/进入、离线数据持久化。
6. **业务 handlers**：根据协议 ID 和游戏模块分组实现；先完成进入主城必需的最小集合，再覆盖其余。
7. **管理/调试**：协议日志、调试 GM API（可选）、测试账号、重置存档。

### 5.2 客户端宿主

优先做 `local-host/`：提供浏览器/WebView 启动壳，加载 Cocos 客户端，提供 `bl`/`wx`/`SQSDK`/`SQSubscribeSDK` shim，访问本地 HTTP/WS。这是最不确定的部分，先做 spike 验证：

- 能否让 `应用` 的 Cocos 引擎在本地浏览器/WebView 启动（需要 webserver + 模块加载 + `wx.loadSubpackage` 兼容）
- 能否在启动前/启动后覆盖 `window.SQSDK`、`bl`、`wx`
- 若浏览器启动不可行，再研究利用 B站 `smallappGame/base_game/shell.game.js` 的启动壳，配合本地 `bl` shim。

最小验证标准：打开本地页面后能走到原游戏的登录页，并以本地账号进入选服/选角。

### 5.3 客户端 patch / URL 重写

- `settings.ad377.json` 的 `server` 指向本地 HTTP。
- `ver.json` 使用服务器本地文件；不要无意改为 check 模式。
- 本地服务器列表返回 `h: "127.0.0.1"`（或本机地址）、`port: <wsport>`、`isWss:false`。
- 对于硬编码的 `https://xk-cn-reg.akbing.com/...`：可以用本地 `XMLHttpRequest`/fetch 拦截按 hostname 重写，或复制客户端后替换主机字符串。两种方式必须有一份可重复脚本。
- `cdn-dhxk.akbing.com` 静态地址可同样重写或保留域名+本地 DNS；最简单是 patch `server` 并让静态路由本地化。
- 不要依赖真实 B站/37 域名；验收时切断外网应仍能运行（除本地服务外）。

## 6. 蜂群分组（Antigravity native_swarm）

**模型**：所有 Gemini worker 指定 `gemini-helium-xhigh`（若 quota/接口不支持则 `gemini-helium-high`），不要用其它模型顶替；`agy models` 可核实。协调者可以在自己的会话中用默认模型，但 worker 必须按用户要求。

**数量**：至少创建 12 个 worker；建议 12–16 个。每个 worker 负责独立文件/目录或独立协议组，禁止两个 worker 同时编辑同一文件。

推荐分组：

1. **codec**：协议 schema 编译器、pack/unpack、帧/XOR/序号/压缩、codec 单测。
2. **ws-auth**：WebSocket 握手 10006/10002/10000/10004/10005、session、账号角色、心跳。
3. **http-gateway**：ver.json/ip/addr/serversV15/notices、签名、本地 hostname 路由与响应。
4. **config-loader**：197 个 config 解码、schema、数据访问层、7 个更新配置的核对。
5. **host-shim**：`bl`/`wx`/`SQSDK`/`SQSubscribeSDK` 本地实现、账号登录、宿主生命周期/存储/分享/更新 stub。
6. **runtime-spike**：独立浏览器/WebView 启动器、模块加载、`wx.loadSubpackage` 兼容、Cocos 启动。
7. **systems-core**：主城/玩家/英雄/背包/装备/任务/邮件等核心数据与协议。
8. **systems-battle**：战斗/关卡/竞技场/爬塔/Boss/远征等。
9. **systems-social**：公会/好友/聊天/排行榜/联合作战等。
10. **systems-economy**：商店/抽卡/活动/福利/充值/签到/任务奖励等。
11. **protocol-coverage**：从客户端 `bc1ToSer`/`bc1ZcNet` 与 xkpro 生成 1502 个 C→S 协议覆盖矩阵，找遗漏，分派补齐。
12. **verifier**：独立端到端测试、外网切断测试、HTTP/WS 协议一致性、界面截图/日志证据。
13. **verifier-2 / verifier-3**：按技能“每 2-4 个 worker 一个 verifier”加，复核 codec、auth、业务数据正确性。
14. 如 `swarm_narrator`/`swarm_monitor` 技能可用，按 native_swarm 技能要求加入 narrator/monitor；不要省略。

DSH/Pi 席位职责：不作为 Gemini worker，但可以做独立的协议/配置研究、代码审查、集成和最终验收；如果它们写代码，先与 Antigravity 协调写范围，避免冲突。

**协调规则**：Antigravity 协调者通过 `swarm` 的 `post_message`/`read_board` 发任务；workers 在 board 上汇报 `[done]`、测试证据、改动路径；协调者不在自己的上下文里完成技术工作。初始阶段先让 `runtime-spike`、`codec`、`ws-auth`、`http-gateway` 并行，最先打通登录链路；其他系统分组随后接入。每个 worker 的 brief 必须包含：拥有哪些文件/目录、不能改哪些、已完成的事实、验证方式、模型、汇报格式。

## 7. 关键验收标准

1. 一键启动本地静态服务 + 游戏 HTTP/WS 服务；无需访问原始 CDN/`xk-cn-reg`/`8rn4u`/B站域名。
2. 本地宿主（或补丁后的客户端）能启动到登录流程，使用本地账号成功登录、获得角色列表、创建/选择角色并进入主城。
3. 游戏 HTTP 接口签名和返回结构正确；WebSocket 登录握手与业务协议可互通。
4. 协议覆盖矩阵：1502 个 C→S 协议全部有处理或明确的占位/后续策略；至少把客户端进入主城后的关键协议跑通。未实现的系统要列出缺口，不假装完成。
5. 所有上报类接口返回成功而不外发；B站 `reportScene`、分享、更新等宿主 stubs 可用。
6. 数据持久化：重启服务后账号/角色/关键进度保留。
7. 测试证据：启动日志、协议测试结果、覆盖矩阵、关键流程截图或 API trace；`README` 写清启动与回滚方式。

## 8. 风险 / 未知

- 客户端是编译后的 Cocos 3.4.1 SystemJS 包，无 source map；语义需从混淆模块和协议字段反推。
- 1502 个 C→S 协议是巨大工作量；先建框架与登录链路，再按覆盖矩阵分派；不要用客户端交互失败伪装成“已实现”。
- 独立浏览器/WebView 启动能否成功是最大技术风险，先做 spike。
- B站 `bl.login` 与 37 SDK 的登录回调对象 shape 需要严格按代码验证；推荐用 `SQSDK` shim 绕过 37 远程校验。
- 37 SDK 是混淆代码；如果保留它，必须准确 mock `bl.request` 响应，否则会出现静默失败。
- 原始镜像保持不变；不要把真实 B站账号、token、API key 写进文档或代码；本地假账号即可。
- Antigravity `swarm` 可能消耗大量 Gemini 配额；先确认模型可用，必要时报告配额限制，而不是换模型。

## 9. 常用命令/入口

```bash
cd <server-root>
cd 指尖像素城

# 校验资源
sha256sum -c SHA256SUMS.txt --quiet
python3 tools/pull_remote.py verify

# Antigravity（在 Antigravity 席位/环境中）
agy models
agy usage
# 加载 native_swarm 技能并使用其 swarm 工具；模型参数使用 gemini-helium-xhigh
```

- 详细外部接口分析：`指尖像素城/OFFLINE-SERVICES.md`
- 关键词：`xkbilibilipf.ts`、`pfctrl.ts`、`lgctrl.ts`、`bc1cconfmgr.ts`、`bc1cngamecfg.ts`、`xkpro.decoded.json`、`sdk-api-map.json`
- 资源配置：`指尖像素城/_meta/remote-plan.json`、`server-root-plan.json`、`final-summary.json`

**不要重新拉取 CDN，除非第 1 节验证失败。不要修改原始资源目录，所有补丁和实现放新目录。先做本地宿主 spike + 登录链路，再铺业务系统。**

## 10. 当前实现状态、未完成协议与待排查问题（2026-12-20 21:38 更新）

> 本节是 2026-12-20 会话的最新交接状态。第 0–9 节是早期搭建约定和资产说明，其中“未实现/待做”等描述以本节和 `integration/coverage-matrix` 的当前导出为准。

### 10.1 当前状态与已交付范围

- live server：**registered=301**，HTTP 8088 / WS 9001；local-host 8090；`/health` 正常。
- 回归：`private-server` 全量 **193 项（192 pass / 1 skip / 0 fail）**；local-host 32 pass；
  `ws_client` ALL_OK 14；audit 70/70；kova 27/27。
- coverage：implemented **262** / partial **45** / stub **1188** / unhandled **7**；矩阵 implemented+partial **307**，B2 PASS。
- 已验证文档：`integration/README.md`、`integration/evidence/FINAL-REPORT.md`、
  `integration/evidence/FEATURE-AUDITS.md`、`integration/coverage-matrix/coverage-matrix.md`。
- 已交付：本地宿主账号门/多存档登录、3× 最小渲染倍率、日志默认隐藏、本地支付确认弹窗；
  新账号引导、16030/16031 任务、16500/16501/16502 领地；160xx 主线冒险；
  本地假支付 11117/11122/21100 与 21101/21120/21122/23120/21149、212xx 总商店；
  主招募 12700/12701 及符文/魔宠/圣物子页 12702-12709、12720-12722；
  主城怪 13414-13418 / 12015-12016 Dmbl 链；主城建筑 133xx；
  商店 P0/P1/P2；区域解锁 13324/13325/13326；Travel 16300/16301/16302/16303/16304/16306/16307/16309。

### 10.2 未完成/未实现部分

**协议覆盖（c1tos2 共 1502 条）**

| 状态 | 数量 |
|---|---:|
| implemented | 262 |
| partial | 45 |
| stub | 1188 |
| unhandled | 7 |

完全未实现 **1195 条**（stub 1188 + unhandled 7），另有 45 条 partial 只实现了部分读写/仍有简化。

| 组 | implemented | partial | stub | unhandled |
|---|---:|---:|---:|---:|
| core | 102 | 17 | 386 | 2 |
| battle | 54 | 16 | 225 | 1 |
| social | 52 | 11 | 277 | 3 |
| economy | 48 | 1 | 300 | 1 |
| ws_auth | 6 | 0 | 0 | 0 |

- 7 个 unhandled（客户端只有 C→S、无 s1toc2 回包 schema）：`11603, 11607, 17104, 21206, 22208, 23136, 30010`。
- 未实现主要 ID 段（括号为 stub 数量）：
  - core：`120xx` 12000-12099（73）、`125xx`（30）、`131xx`（26）、`124xx`/`322xx`（各 22）、`116xx`（18）、`111xx`（16）、`134xx`（14）等。
  - battle：`153xx`（48）、`156xx`（32）、`154xx`（22）、`183xx`（17）、`184xx`（11）、`168xx`（10）等。
  - social：`234xx`（29）、`220xx`（26）、`202xx`/`215xx`（各 20）、`235xx`（17）、`183xx`（13）、`231xx`（12）、`238xx`（11）等。
  - economy：`236xx`（39）、`234xx`（28）、`323xx`（26）、`317xx`（24）、`322xx`（18）、`184xx`/`235xx`/`324xx`（各 15）、`318xx`（14）等。
- 按客户端模块引用统计（一个协议可能引用多个模块），未实现协议主要集中在：
  `actctrl.ts`≈171、`armyctrl.ts`≈77、`towerdefctrl.ts`≈43、`heroctrl.ts`≈41、
  `slglikectrl.ts`≈36、`xkhjctrl.ts`≈36、`maincityctrl.ts`≈33、`jxjzctrl.ts`≈30、
  `chatctrl.ts`≈29、`friendctrl.ts`≈27、`realmwarctrl.ts`≈25、`gwarctrl.ts`≈24、
  `beastctrl.ts`≈24、`yytxctrl.ts`≈22、`mazectrl.ts`≈21、`xkcholylandctrl.ts`≈21。
  大白话：活动 / 跨服赛季 / SLG 世界 / 公会战 / 塔防 / 英雄活动页 / 大量社交子玩法尚未接入。
- 完整逐 ID 未实现清单（按组列出）见
  `integration/coverage-matrix/coverage-matrix.md` 的“未实现清单”部分；结构化数据见
  `integration/coverage-matrix/coverage-matrix.json`。

**已上线功能中的已知简化/未覆盖项**（不是协议计数，接手时需注意）：

- 主招募：`12710`（圣灵神殿）与 `12711` 当前客户端不可达/不属于主招募；已确认不注册。
  `12720-12722` 已实现圣物祈愿；`12723` 继续由 `wish.js` 提供。
- Travel：`16305` 当前没有 `f2a3me_lev` 的变化源，因此未主动推送；16309 自动派遣由客户端触发，
  服务端只做开关状态与手动/自动派遣逻辑；16308/16310 为请求时懒结算推送。
- 商店 P2：部分活动（如 22206/22207、23677/23679、福利页某些预取/活动读）因配置缺少活动实例，
  只实现了最小占位读；月卡、VIP、特权、皮肤、终身卡、限购、每日充值、战令/基金、首充、好友分享等 P1/主要 P2 已接。
- 主线 160xx：16001 采用确定性通关，未做真实队伍战斗与全部守关等级/阵容校验；挂机等为简化产出。
- 主城建筑：133xx 主要路径已接；13309 免费加速只按门槛直接完成，部分产出加成/建筑特殊交互仍为简化；
  区域解锁目前默认开放区域 1 与主岛 99，其余按条件解锁。
- 本次尚未做真实浏览器/手机画面级的完整点击验收；下面的用户反馈说明 UI 层仍有需要排查的问题。

### 10.3 用户反馈的待排查问题（用户明确表示先不开发）

以下为 2026-12-20 用户实际进入主城后的观察，**本轮只记录，不修改代码**：

1. **主城区域未解锁**：进入主城后，主城这块区域显示为未解锁，并且被灰色遮罩覆盖。
2. **怪物与建造按钮显示为“解锁”**：对所有怪物的战斗按钮都是“解锁”，而不是“挑战”；
   建造设施时同样显示“解锁”，并且没有提示任何材料消耗，也没有提示会得到什么奖励。

排查时优先检查（仅为记录线索，不代表已定位）：
- 区域解锁：`private-server/src/systems/core/area.js`（13324/13325/13326）和
  `player.state.battle.areas.unlocked`；当前默认开放区域 1 与主岛 99，其余州/区域需解锁。
- 怪物按钮：`private-server/src/systems/core/monster.js` 的 13415/13416（`unlock` 字段）、
  `battle/arch-monster.js` 的 13417，以及 12016/12015/13418 链路。
- 建造按钮与消耗/奖励提示：`battle/city.js` 的 13300、`core/city.js` 的 13301/13303/13305/13306/
  13309/13310、`core/city-logic.js`/`core/city-prod.js` 的解锁条件、成本和奖励读取，以及客户端对
  `13324`/`13325` 区域状态的使用。
- 玩家描述的两个现象可能互相关联（区域/城市锁定状态可能导致怪物与建筑 UI 统一显示“解锁”），待后续复现确认。

**状态：仅记录，暂不开发；等用户后续明确指示再进入排查/修复。**

### 10.4 用户提出但当前未授权开发的需求（2026-12-20 21:45 记录）

用户曾提出以下需求：
- 在开始界面的账号选择处支持删除账号。
- 所有账号进入时不应使用同一个角色名；角色名应直接沿用创建账号时的用户名。

随后用户明确要求：该项需求没有让 AI 开发，要求立即终止并写入交接文档。本轮遵照执行：

- **状态：未授权开发 / 暂缓**。在用户后续明确指示前，不要开始实现。
- 本轮未修改账号门、宿主或服务端的账号删除/角色命名功能；`private-server` 与 local-host 均未因本需求重启。
- 说明：收到终止指示前，工作区曾短暂出现 storage 删除账号、HTTP 删除接口及对应测试草稿；收到指示后已全部撤回。live server 仍为 301 handlers，`/health` 正常。
- 待用户以后确认的边界：删除账号是仅删本地档案还是同时删服务器角色/存档；是否需要二次确认；用户名是否唯一；已有角色名是否从旧名迁移；与每账号多角色存档的交互方式。
