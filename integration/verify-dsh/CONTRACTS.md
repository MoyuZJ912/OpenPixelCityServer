# DSH 独立复核：协议与宿主契约（依据客户端源码）

> **2026-12-20 修订（以真实客户端源码为准，已用源码逐条复核）**
> - 全部定长整数、字符串长度、数组长度、帧头 totalLen/id 都是**小端**（CCByte `this.$curEndian=!0` 直接传给 DataView 的 littleEndian 参数）。
> - C→S 帧：`[totalLen:u32 LE = 3+codecLen][id:u16 LE][seq:u8][codec]`，整帧 `encodeByKey(key,32,32)`。
> - S→C 帧：`[totalLen:u32 LE = 2+codecLen][id:u16 LE][codec]`，**没有内层 id**，整帧 `encodeByKey(key,32,32)`。
> - `encodeByKey`：先 XOR 前 min(front,len) 字节；再对“剩余 len-front 字节”的末尾 min(back,len-front) 字节 XOR（不是独立的“整帧末 32”）。
> - 首包 10006 用 **key=1**（连接初始 `$useKey=1`）发送 `{s2e3q:39,k2e3y:22}`；客户端 setUseParam(39,22) 后 key=22、seq 从 39 起。seq 不参与校验。
> - 10003 **不在 c1tos2**，是服务端在 10005 成功后主动推送的 S→C 包。
> - 本节以下 §1/§2/§3 的旧描述如与以上冲突，以本修订框为准；`ws_client.mjs`/`frame_sim.mjs` 已同步修订。

来源（只读）：
- `指尖像素城/app/cocos-js/cc.1f122.js`：`CCByte`（`zH`）、`CCNetwork`（导出名 `GNetWork`，`wV`）、`wH/CH/EH/SH` int64 辅助
- `指尖像素城/app/src/bundle-scripts/main/index.71f58.js`：`lgctrl.ts`、`xkbilibilipf.ts`、`pfctrl.ts`、`basepf.ts`、`SQMiniGameSDK.ts`
- `指尖像素城/app/gamebridge.js`
- `指尖像素城/_meta/xkpro.decoded.json`

## 1. 字节序与字段编码

- `DataView` 的 littleEndian 参数 `$curEndian=true`，所有定长整数**小端**（2026-12-20 修订）。
- int64（`CCByte` 的 `compress/decompress` 分支）：`CH(str)` 把 `"h~l"`（十进制）拆成高/低 32 位，**无 `~` 时 h=l=0**；线上先写低 32 位 `lByte` 为 **uint32**，再写高 32 位 `hByte` 为 **int32**；读侧 `EH({lByte:getUInt(), hByte:getInt()})` 返回 **`"h~l"` 字符串**（如 `"0~12345"`）。若服务端给客户端发数字（JS number），客户端会 `num.toString().split("~")` 找不到 `~` 而得到 h=0,l=0 → **发给客户端的 int64 必须是 `"h~l"` 字符串**（低 32 位十进制，无符号范围）或 `lByte/hByte` 一致的表示；服务端内部收包时 `EH` 返回的是字符串，解析时要同时接受数字与 `"h~l"`。
- 其他：`int8`=setByte(255&t)、`uint8`=setByte、`int16`=setShort、`uint16`=setUShort、`int32`=setInt、`uint32`=setUInt 均小端定长；`string`=`setUTF`：**uint16 长度前缀 + UTF-8 字节**（非 ASCII 变长）。
- `array`：空数组写 `setUShort(0)`；非空写 `setShort(length)`（int16，≤32767）再逐项 `compress(fields[i], item)`；逐字段依赖 `fields` 子表。`decompress` 读数组：`h=getShort()`，`h>0` 循环；读完后若 `rdpos != wtLen` 则整包解失败（`null`）；`compress` 遇到字段值 `null/undefined` 返回 `false`，整包发送失败。
- 协议表字段类型集合：`int32/int8/array/int16/uint8/string/int64/uint32/uint16`（无 bool、无 float、无嵌套 struct，嵌套只出现在 array 的 `fields`）。数组元素字段名与协议字段名一样是混淆名，原样使用。
- 打表（`xkpro.decoded.json`）：`c1tos2` 1502 条、`s1toc2` 1634 条；id 范围 10000–32421。c1tos2 `10000` 字段顺序：`p2l3atform, s2e3rver_id, a2c3count, c2h3annel, t2i3mestamp, t2o3ken, c2l3ient_ver, j2s3on, c2o3okie`；`10002` 空表；`10004/10005` 等见文件。

## 2. 帧格式（2026-12-20 修订，以真实客户端 `outDatas`/`checkDatas` 源码为准）

- WebSocket 二进制帧；`inServer()`：`new WebSocket(("ws"|"wss")+"://"+ip+(port?":"+port:""))`，`binaryType="arraybuffer"`。客户端连接初始 `$useKey=1`、`$useIdx=-3`。
- `CCByte.encodeByKey(key, front, back)`：先 XOR 前 `min(front,len)` 字节；再对剩余 `len-front` 字节的末尾 `min(back, len-front)` 字节 XOR（len<=front+back 时全帧只 XOR 一次；长帧中间不加密）。
- **C→S（客户端 `outDatas`）**：`[totalLen:u32 LE = 3+codecLen][id:u16 LE][seq:u8 = $useIdx][codec]`，整帧 `encodeByKey(key,32,32)`。seq 仅在客户端内部递增（消费后 +1，>=127 归 0），服务端解析后可忽略，不进回包。
- **S→C（服务端）**：`[totalLen:u32 LE = 2+codecLen][id:u16 LE][codec]`，整帧 `encodeByKey(key,32,32)`。**没有内层 id**：客户端 `checkDatas` 读 totalLen/id 时临时按 key 解密，再对 codec 段 `encodeByKey(26,32)`，正好抵消帧级 XOR，解出明文 codec。
- **10006 首包**：用 **key=1** 编码：`04 00 00 00 16 27 27 16` XOR 1 → `05 01 01 01 17 26 26 17`（totalLen=4 LE, id=10006 LE, codec=[39,22]）。客户端 `bc1p10006r` 调 `setUseParam(39,22)` 后 key=22、seq=39。
- 服务端解 C→S：按 key=22 还原整帧，读 totalLen/id/seq，codec 长度 = totalLen-3。长度异常按 totalLen 跳过/丢弃，不崩溃。
- **心跳**：客户端每秒（`bc1fxtjshd`）检查，发 `10002{}`；服务端回 `10002{t2i3me:uint32=当前秒}`。
- 2026-12-20 之前本文件此节的“大端、无 seq、S→C 内层 id、key 固定 22”等描述为错误；`frame_sim.mjs`/`ws_client.mjs` 已按本节修订。

## 3. 握手与登录链路（真实客户端读法）

1. WS 连接成功 → 服务端立即发 `10006`（见 §2 关键推论）。
2. 客户端 `setUseParam(39,22)` 后立即发 `10002{}`；服务端回 `10002{t2i3me}`。
3. 客户端发 `10000`：`{p2l3atform(服务器 pf), s2e3rver_id(服务器 sid), a2c3count(uid), c2h3annel=gid+"_"+pid, t2i3mestamp, t2o3ken, c2l3ient_ver=BC1CN_VER("1.3.46"), j2s3on=JSON字符串, c2o3okie}`。
   - `j2s3on` 内含 `{os, client_ori_version, evtInfo:{share_id,share_time,is_new}, client_id:(pid||""), pid, gid, goodShow:0, location, username?, timestamp?, ...xkaloginParams}`。
   - `bc1p10000r`（lgctrl.ts）：发送字段用 `C=BC1CN_VER("1.3.46")`，但回包比较的是 `_=BC1CN_SER_VER("93")`：`c.c2l3ient_ver != _` → 205/204“版本维护中”。因此**服务端 10000 回包的 `c2l3ient_ver` 必须是 "93"**（不是回声 1.3.46；2026-12-20 真机实测修正）。
4. `10000` S→C：`{c2o3de(int8,1=成功), m2s3g, p2l3ayer_list(array of {p2l3ayer_id int64, n2a3me string, s2e3x int8, l2e3vel int32, r2e3g_time int32}), c2l3ient_ver(string), a2c3count(string), c2o3okie(string), open_time(uint32)}`。
   - `p2l3ayer_list` 非空 → 客户端等 LoadingCtrl 资源加载完发 `10005{p2l3ayer_id}`；空 → 客户端直接发 **`10004{}`**（无字段）请求创建角色。
5. `10004` S→C：`{c2o3de(int8,1=成功), m2s3g, p2l3ayer_id int64, n2a3me, s2e3x int8, l2e3vel, r2e3g_time}`；成功后客户端自动发 **`11716{n2a3me, s2e3x=1}`**，服务端回 `11716{c2o3de(int8,!=0 成功), n2a3me}`。
6. `10005{p2l3ayer_id}` C→S → S→C `{c2o3de(int8,!=0 成功), m2s3g}`；成功后客户端切到 GAME 状态（`bc1fNextSta(GAME)`）。`10003` 只存在于 `s1toc2`（字段 `t2i3me`、`o2p3en_time`），**是服务端在 10005 成功后主动推送**的包（客户端 `bc1pf10003r` 处理）；服务端需保证 `t2i3me` 为服务器当前秒、`o2p3en_time` 为角色 open_time。
   - 成功标志：`10000.c2o3de==1`、`10004.c2o3de==1`、`10005.c2o3de!=0`、`11716.c2o3de!=0`。
7. `10001` S→C `{m2s3g}` = 踢回登录提示。
8. 未知 S→C id：客户端 `bclfdayin("recv pt is't listening ==>"` 丢弃（不崩），但只应发送客户端注册过的 id；未实现的 C→S 可忽略（不回包）或按该协议的回包 id 回最简成功包。

## 4. HTTP 接口契约

- `POST https://xk-cn-reg.akbing.com/serversV15?=<ms>`（`bc1fgetSerTag` 也走此路径，多 `ms_id,p,pf,tdchannel` 字段）：
  - 请求 JSON `{channel, account, ext, date_time, sign, tdchannel}`；`sign = md5(channel + date_time + account + seriKey)`；`seriKey = t63m28VK1kypccnnD43qwYb2m`。
  - 响应外层 `{"data": {pld, wss, wh, ms, ds}}`（`bc1fSerCallBack` 用 `JSON.parse(r).data`）。
  - `bc1fgetSerList` 使用 `channel=account`？—— 请求体构造在 `pfctrl.ts` `bc1fgetSerList`，以该源码为准；`account` 为 uid。响应 `ds[]` 项需含 `pf, sid, sn, h, port, state, isWss, ot`；`xkfRecvSers` 取 `c.ds[0]`、`c.pld`、`c.wss`、`c.wh`（维护标志）、`c.ms`（`xkfSetSrMaxCounts` 转 int）。**本地服务器：`h:"127.0.0.1"`（或 `127.0.0.1/xkminirelease_1`）、`port:<ws端口>`、`isWss:false`、`state:0`（源码 `SerState={n2o3rmal:0, close:1}`；1 会被客户端当成维护）。`wss:false`、`wh:false`/0。
- `POST https://xk-cn-reg.akbing.com/notices?=<ms>`：`sign` 同式 `md5(channel+date_time+account+seriKey)`；响应 `{"data":[{auto_push, custom, cont, level, tags}]}`（可为空数组）。
- `GET https://xk-cn-reg.akbing.com/ip/addr?date_time=<ms>&sign=<md5(ms+seriKey)>`：响应 `{"data":{city_name, region_name, country_name}}`（客户端直接 `USER_LOCATE=parsed.data`）。
- `ver.json` 必须保持 `{"chkVer":"","lgpri":1,"tasteVer":""}`；不得改成 `1.3.46`（否则 `isCheck=true` → 配置走 `check/config/` 且服务器列表走 fallback）。
- 客户端本地路径解析：`basepf.ts` 的 `bc1fServerUrl`=`https://xk-cn-reg.akbing.com/serversV15`，`bc1fNoteUrl` 需以源码为准。XHR/fetch 拦截应至少覆盖 `xk-cn-reg.akbing.com`、`cdn-dhxk.akbing.com`；`seriKey` 常量固定。

## 5. 宿主 shim 契约（bl / wx / SQSDK / SQSubscribeSDK）

- `app/gamebridge.js` 顶层立即执行：`window.SQSDK = require("./37sdk/sdk-MIX-BL-4.6.9")`（真实 37 SDK，方案 A 需在它加载前替换 `window.SQSDK` 或直接不加载该文件/用 `define` 拦截）；随后 `bl.getSystemInfoSync()`（需返回 `statusBarHeight, screenHeight, screenWidth, windowWidth, windowHeight, platform, system, brand, model, SDKVersion, safeArea.bottom`）；`bl.setKeepScreenOn({keepScreenOn:true})`；`bl.onShow(cb)`；`bl.getLaunchOptionsSync()`（返回 `{query:{}, scene:...}`）。
- `sdkObj`（`gamebridge.js` 内联定义，`globalThis.sdkObj`）各方法依赖的 `bl.*`：
  - `bl.openCustomerServiceConversation(e)`、`bl.getUpdateManager()`（返回对象：`onCheckForUpdate(cb)`、`checkUpdate({success})` → 通过 `success({hasUpdate:false})` 回调、`onUpdateReady`、`onUpdateFailed`、`applyUpdate`）、`bl.showModal({title,content,success,fail})`（可立即 `success({confirm:false,cancel:true})` 避免弹窗阻塞）、`bl.restartMiniProgram`、`bl.exitMiniProgram`、`bl.navigateToMiniProgram({appId,path,success,fail})`、`bl.getWindowInfo()`（`{windowWidth, windowHeight}`）、`bl.createGameClubButton(info)`（返回带 `show/hide/destroy` 的对象）、`bl.setClipboardData({data,success,fail})`、`bl.reportScene({sceneId,costTime,success,fail})`（直接 success 空）、`bl.navigateToScene({scene:"sidebar",success,fail})`、`bl.checkScene({scene:"sidebar",success,fail})`（success `{isExist:false}`）、`bl.getStorageSync/setStorageSync/removeStorageSync`。
- `xkbilibilipf.ts` 初始化（经 `SQPlatformSDK` → `window.SQSDK`）：`SQSDK.init({gid:"1023513", appkey:""}, okCb, failCb)`（**B站 gid=1023513**，pid=`823`（非 iOS/mac）或 `824`）；`SQSDK.setShare({title, imageUrl}, cb)`；`SQSDK.getCpParams({pid, gid}, cb)`，`cb` 需 `{state:0, data:{region_id:<任意>}}` 才会被 `xkfRecvCpParams` 采用（`state` 为 0 成功）；
- `SQSDK.login(info, okCb, failCb)`：`okCb(loginData)` 被包装成 `{c2o3de:1, data:loginData}`；`xkfNativeSdkLged(c)` 读 `c.data.uid`、`c.data.token`、`c.data.pid`、`c.data.gid`；`xkfMiniSdkLged` 另读 `c.data.user.uid`、`c.data.openid`。**本地回调建议**：`{uid:"100001", token:"local-token", pid:"823", gid:"1023513", openid:"open-100001", user:{uid:"100001"}}`（uid 为数字字符串；`c2h3annel` 将变为 `1023513_823`）。
  - 之后客户端请求 `GET https://xk-cn-reg.akbing.com/ip/addr?...` 再 `serversV15`；`xc预登录` 缓存：`bAef` 调 `bc1fLgBef → xkfReqSdkLg → xkfPreLgBack`，同一 `okCb` 数据同时用于 10000 登录。
- 其他 `SQSDK` 方法（`SQMiniGameSDK.ts` 映射，须全部提供为 async/sync 成功）：`initSubscribe`, `createRole`, `enterGame`（=submitRole）, `upgradeRole`, `pay(d, ok, fail)`, `dataReport`, `mediaReport`, `share`, `setShare`, `addShortcut`, `getGameClubData`, `overGuideScene`（如被调用）, `mediaReport`；全部空实现 + 成功回调（`ok && ok({state:0,...})`）。`SQMiniGameSDK.createRole/submitRole/pay` 调用 `SQSDK.createRole/enterGame/pay` 时可能无回调参数 —— shim 必须容忍无回调。
- `globalThis.SQSubscribeSDK`：`init(e, cb)`→`cb({code:0})`；`showSubscribe(n, cb)`→`cb({...code:0})`（`xkbilibilipf` 的 `xkfInitSubMess` 用 `code==0` 判可订阅）。
- `bl.login`：方案 A 下仍提供，回调 `success({code:0, data:{uid, token}})`（或 `{errMsg:"login:ok", code:0, authCode:...}`）；**不得发任何外网**。
- `bl.request({url, success, fail, complete})`：按 URL 分类：上报/分析/支付/弹窗/37 接口一律直接 `success({data:{state:0, msg:"ok"}, statusCode:200, header:{}})`（`8rn4u.com`、`bilibili.com`、`biligame.com`、`37.com.cn`、`shanyu`、`37hwin` 等；**绝不实际外发**）。`bl.request` 若被 37 SDK 在方案 B 下用于本地网关，需返回与 `_meta/sdk-api-map.json`/`OFFLINE-SERVICES.md` 契约一致的数据（`LOGIN_API` 等）。
- 全局：`window.SQSDK`、`globalThis.SQSDK`、`sdkObj`、`bl`、`wx`（至少 `getSystemInfoSync`, `loadSubpackage`, `onMemoryWarning`, `triggerGC`, `login`）、`globalThis.SQSubscribeSDK`、`globalThis.isBilibili=true`、`globalThis.bclfdayin`、`globalThis.xknetprint`。
- `JSON.parse` 已被 `gamebridge.js` 包裹（空串返回 null），宿主不要破坏该包裹。

## 6. 配置

- `server_root/config/*.bin` 解密：`CCByte.getUTF8OfKey(4648)`：`n=4648&255=40`、`i=(4648>>8)&255=18`；长度 4 字节 little-endian 且每字节 `^40`；正文每字节与 `[40,18]` 循环异或后按 UTF-8 解码；明文为 JSON。197 个全部校验。
- 配置名来自 `bc1cngamecfg`（195 唯一）+ `bc1cnbegincfg`（`l4a5nguage_cfg`, `s4e5rver_cfg`）；优先用 `server_root/config/`（7 个比 bcpzdir 新）。

## 7. 待运行时对拍的未决点

1. 10006 帧真实布局（按 §2 推论：`useKey=22, useIdx=39`；有真实包或客户端运行时抓包后核对）。
2. `ds[].state` 的“正常”取值（0 或 1）与 `wh` 的真假值约定。
3. `10003` S→C 字段与触发时机（`s1toc2['10003']` 全字段）。
4. `M.bc1vxtjcsj`/`M.bc1vxtzdsj` 心跳阈值（pfcfg）。
5. `bAef`（`bc1fLgBef`）与 `bc1fLg` 的先后对 `10000` 的 `c2o3okie` 等字段的影响（如登录顺序出现异常再复核）。
6. `bc1fgetSerList` 的请求体字段（`channel` 是否等于 `gid_pid`、`ext` 内容）。
