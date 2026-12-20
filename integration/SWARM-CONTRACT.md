# 指尖像素城私服 · 蜂群实现契约（协调者版本）

所有 worker 开工先读：
- `<server-root>/HIVE-HANDOFF.md`
- `<game-root>/OFFLINE-SERVICES.md`
- `<server-root>/integration/verify-dsh/CONTRACTS.md`（帧/字段/宿主硬约束，**优先级最高**）
- 本文件（模块与接口约定）

## 0. 硬规则

1. **只读** `<game-root>/**`、`integration/verify-dsh/**`、`integration/protocol-usage*`。原始镜像不能改。
2. 只写自己的目录（见各自 brief）。**不要改别人的文件**；需要改接口就在最终汇报里写明，由协调者处理。
3. 帧格式以**真实客户端源码**为准（2026-12-20 复核 cc.1f122.js 的 GNetWork.outDatas/checkDatas；早先 CONTRACTS.md/frame_sim.mjs/ws_client.mjs 的描述有误，以本节为准）：
   - **encodeByKey(key, front, back)**：先 XOR 前 `min(front,len)` 字节；再对「剩余 `len-front` 字节」的末尾 `min(back, len-front)` 字节 XOR。当 `len<=front+back` 时所有字节只 XOR 一次（不是两次抵消）。长帧中间不加密。
   - **C→S（客户端 outDatas）**：`[totalLen:u32 BE = 3 + codecLen][id:u16 BE][seq:u8][codec]`，然后整帧 `encodeByKey(key, 32, 32)`。seq = 客户端 `$useIdx`（初值 39 来自 10006 的 s2e3q；每次发后 +1，>=127 归 0；初值 -3 时不发）。服务端解析后**忽略 seq**（不做严格校验）。
   - **S→C（服务端）**：`[totalLen:u32 BE = 2 + codecLen][id:u16 BE][codec]`，整帧 `encodeByKey(key, 32, 32)`。**没有内层 id**：客户端 checkDatas 读 totalLen/id 时临时按 key 异或，随后对 codec 段再做 `encodeByKey(key,26,32)`，正好抵消帧级 XOR，解出明文 codec。
   - **首包 10006**：连接时客户端 `$useKey=1`（inServer 里 `this.$useKey=1`），所以首个 10006 帧必须用 **key=1** 编码：`[u32 4][u16 10006][u8 39][u8 22]`（s2e3q=39, k2e3y=22）。客户端 `bc1p10006r` 调 `setUseParam(39,22)` → 之后 C→S/S→C 全部 **key=22**、seq 从 39 起。
   - 服务端解 C→S：按 key=22 还原整帧 XOR，读 totalLen/id/seq，codec 长度 = totalLen-3。长度异常时跳过/丢弃，不要崩溃。
   - 注意：`integration/verify-dsh/frame_sim.mjs` 与 `ws_client.mjs` 按旧描述实现（extra XOR / inner id / 2+len），与真实客户端不兼容；不要用它们做最终判定。Kova 的独立验收脚本在 `integration/kova-verify/run.mjs`（已按真实源码）。
4. 字段类型：`int8/uint8/int16/uint16/int32/uint32/string/int64/array`；全部**小端**（CCByte $curEndian=true 传给 DataView 的 littleEndian 参数）。
   - `string`：u16 长度（小端）+ UTF-8。
   - `array`：空 `u16=0`；非空 `i16 长度`（小端）+ 每项按 `fields` 逐字段编码。嵌套只出现在 array.fields。
   - `int64`：先写低 32 位（uint32，小端），再写高 32 位（int32，小端）；**发给客户端必须是 `"高~低"` 字符串**（如 `"0~123"`）；收包解析同时接受 number 与字符串。
   - `encodeByKey` 语义：先 XOR 前 front 字节；再对剩余部分末尾 back 字节 XOR（可重叠→抵消）。参考 `integration/verify-dsh/frame_sim.mjs`。
5. 协议表：`指尖像素城/_meta/xkpro.decoded.json`，`c1tos2` 1502 条、`s1toc2` 1634 条；字段名原样使用（混淆名）。
6. 上报/外网域名（`8rn4u.com`、`bilibili.com`、`biligame.com`、`37.com.cn`、`shanyu`、`37hwin`、`akbing.com`）在本地实现中**绝不真实外发**，统一返回成功/空数据。
7. 诚实标注：固定回包标 `stub`，真实实现的标 `implemented`；不要用假证据。
8. 验证：每个 worker 必须实际运行自己的测试并把命令+输出写进汇报。Node 24，ESM（`"type":"module"`），依赖只有 `ws`（已装在 `private-server/node_modules`）。
9. 协调者已写好 `private-server/src/systems/dispatch.js` 与 `private-server/src/main.js`，不要改；按下面接口对接。

## 1. 目录与所有权

| 区域 | 所有者 | 内容 |
|---|---|---|
| `private-server/src/codec/**`, `private-server/test/codec/**` | codec | 编解码/帧/schema |
| `private-server/src/ws/**`, `private-server/test/ws/**` | ws-auth | WS 网关/会话/握手 |
| `private-server/src/http/**`, `private-server/test/http/**` | http-gateway | 静态+业务 HTTP |
| `private-server/src/config/**`, `private-server/test/config/**` | config-loader | 配置解密/索引 |
| `private-server/src/storage/**`, `private-server/test/storage/**` | storage | 账号/角色/持久化 |
| `local-host/shim/**`, `local-host/test/**` | host-shim | bl/wx/SQSDK/SQSubscribeSDK |
| `local-host/web/**`, `local-host/server.js`, `local-host/spike/**` | runtime-spike | 浏览器启动壳 |
| `private-server/src/systems/{core,battle,social,economy}/**` | 对应 systems worker | 协议 handler |
| `integration/coverage-matrix/**`, `integration/tools/coverage*` | protocol-coverage | 覆盖矩阵 |
| `integration/start.sh`, `integration/start-all.sh`, `integration/README.md`, `integration/stop.sh` | integration-worker | 启动/文档 |
| `integration/verify-swarm/**` | verifiers | 独立复核 |
| `private-server/src/tools/coverage-export.js` | protocol-coverage | 导出实际注册表 |

## 2. 模块接口（必须严格导出）

### 2.1 codec — `private-server/src/codec/index.js`
```js
export const USE_KEY = 22, USE_IDX = 39, INITIAL_KEY = 1;
export function loadProtocol(protoPath) // -> { c1tos2: Map<number, fields[]>, s1toc2: Map<number, fields[]>, raw }
export function encodeFields(fields, obj) // -> Uint8Array（缺字段抛错；int64 支持 number 与 "h~l"）
export function decodeFields(fields, bytesOrBuf) // -> object；必须读完所有字节，多余字节抛错
export function buildCSFrame(id, codecBytes, key = 22, seq = 0) // -> Uint8Array（[3+len][id][seq][codec]）
export function parseCSFrame(frame, key = 22) // -> { id, seq, payload: Uint8Array } | null（长度非法返回 null，不抛）
export function buildSCFrame(id, codecBytes, key = 22) // -> Uint8Array（[2+len][id][codec]）
export function parseSCFrame(frame, key = 22) // -> { id, payload/codec }
export function encodeMessage(fields, obj) // = encodeFields
export function decodeMessage(fields, bytes) // = decodeFields
export function xorEdge(buf, key, front, back) // 可选导出：真实 encodeByKey 语义
```
必须与 `integration/verify-dsh/frame_sim.mjs`、`ws_client.mjs` 的双向向量一致。

### 2.2 ws — `private-server/src/ws/gateway.js`
```js
export function attachWebSocket({ server, protocol, store, config, dispatch, log, key = 22 })
  // -> { wss, close(), stats() }
```
- 必须用 `ws` 包（`import { WebSocketServer } from "ws"`），`new WebSocketServer({ server })`，支持任意 path（客户端会连 `/xkminirelease_1`）。
- 连接建立立即发 10006（`buildSCFrame(10006, encodeFields(s1toc2[10006], {s2e3q:39,k2e3y:22}), INITIAL_KEY=1)`；之后所有帧 key=22）。
- 收 C→S：parse；10002 回 `{t2i3me: nowSec}`（uint32）；10000 按 CONTRACTS §3 处理（生成/读取 account，回包 `c2l3ient_ver` 必须为 BC1CN_SER_VER="93"，返回角色列表）；10004 调用 `store.createPlayer`；11716 改角色名/性别并回复；10005 进入角色（session.playerId/player 绑定，回 c2o3de=1）；10003 回 `{t2i3me: nowSec, o2p3en_time: player.openTime || nowSec}` 并触发 **主城首轮**（由 systems 层 `dispatch.handle` 的 10003 handler 或 ws 调用 dispatch 均可，注意不要重复处理）。
- 其他 id 一律交给 `await dispatch.handle(session, id, data)`。
- `session` 对象：`{ uid, account, channel, ver, playerId, player, send(id, dataObj), sendRaw(bytes), close(code), kick(msg), ... }`。`session.send(id, obj)` 用 protocol.s1toc2 + buildSCFrame 编码；`session.player` 在进入角色后刷新为 store.getPlayer(playerId)。
- 会话/踢下线/重连/账号绑定、心跳超时可做基础实现；确保异常不崩进程。
- 测试：写 `private-server/test/ws/*.mjs`，可用 `integration/verify-dsh/ws_client.mjs --port` 做黑盒（需要 main 起得来，可先用临时 server 测试）。

### 2.3 http — `private-server/src/http/handler.js`
```js
export function createHttpHandler({ projectRoot, wsPort, store, config, dispatch, log })
  // -> async (req, res) => void，处理所有路径（含 404）
```
- 静态映射（`projectRoot` = 指尖像素城目录）：
  - `/formal/bilibili/ver.json` → `server_root/ver.json`（逐字节一致，`chkVer` 保持空串）
  - `/formal/bilibili/config/<name>.bin` → `server_root/config/<name>.bin`
  - `/formal/bilibili/remote/**` → `remote/**`
  - `/formal/bilibili/xkbilibilicode.jpg` → `server_root/xkbilibilicode.jpg`
  - `/formal/newwxxk/xkclubimg.png` → `external/cdn-dhxk.akbing.com/formal/newwxxk/xkclubimg.png`
  - `/xk/**` 可选映射到 `app/**`（供本地宿主页面加载客户端，加 CORS 允许）
- 业务：
  - `GET /ip/addr?date_time&sign`：`sign=md5(date_time+seriKey)`；返回 `{data:{city_name:"Local",region_name:"Local",country_name:"CN"}}`
  - `POST /serversV15`（可带 `?<ms>`）：解析 JSON，校验 `sign=md5(channel+date_time+account+seriKey)`；返回 `{data:{pld:[], wss:false, wh:0, ms:{}, ds:[{pf:<channel>, sid:1, sn:"本地服", h:"127.0.0.1", port:<wsPort>, state:0, isWss:false, ot:0}]}}`。`pf` 取请求 channel 或默认 `"1023513_823"`。结构按 HANDOFF 4.2。
  - `POST /notices`：校验签名（同 `channel+date_time+account+seriKey`），返回 `{data:[]}`。
  - `GET /health` → `{ok:true,...}`。
- 必须加 `Access-Control-Allow-Origin: *`、处理 OPTIONS。`seriKey = t63m28VK1kypccnnD43qwYb2m`。
- 签名错误返回明确 400 JSON（记录行为）。
- 测试：`private-server/test/http/*.mjs` 起真实 server 用 fetch 验证。

### 2.4 config — `private-server/src/config/index.js`
```js
export async function loadConfigs(projectRoot) // -> { get(name), names(), has(name), all(), source(name) }
```
- 读 `server_root/config/*.bin`（优先）与 `bcpzdir` 旧副本；解密：长度 4 字节 LE 每字节 `^40`；正文与 `[40,18]` 循环 XOR；UTF-8 → JSON。
- 197 个全部成功；7 个更新表确认取自 server_root：`c4h5arge_cfg`、`g4i5ft_cfg`、`a4c5tivity_gift_cfg`、`g4e5ar_cfg`、`yy_gold_stone_cfg`、`yy_wish_recruit_cfg`、`yy_hero_token_new_cfg`。
- 文本格式：`.bin` 解密后是 JSON；`get(name)` 接受带或不带 `.bin`。返回解析后的对象。
- 单测：197/197、7 个对比 bcpzdir 不同。

### 2.5 storage — `private-server/src/storage/index.js`
```js
export function createStore({ dataDir, log })
```
必须提供：
- `getOrCreateAccount(uid, meta?)` → `{uid, token, createdAt, lastLoginAt, players:[playerId...]}`；token 稳定（`local-token-<uid>` 或类似）。
- `getAccount(uid)` → account | null；`saveAccount(account)`。
- `listPlayers(uid)` → player[]
- `createPlayer(uid, {name, sex})` → player（自动分配 uint32 范围内唯一数字 id，如 100001 起；`openTime` 秒级；初始 `level:1, exp:0`；`state:{}`）
- `getPlayer(id)` → player | null；`savePlayer(player)` 立即持久化；`deletePlayer(id)`。
- `nextId(kind)`、`flush()`、`stats()` → `{accounts, players, file}`、`reset()`。
- 持久化文件：`dataDir/store.json`，原子写（tmp+rename）；每个写操作后同步落盘，保证 kill 后重启可恢复。启动时加载。
- player 必需字段：`{ id:number, uid, name, sex, level, exp, createdAt, lastLoginAt, openTime, loginCount, state:{} }`。`state` 自由 JSON，供各系统保存状态。
- 测试：创建/保存/重启（新 store 实例）读取验证。

### 2.6 systems handler 约定
`private-server/src/systems/index.js` 由协调者写（若不存在会创建）：
```js
import core from "./core/index.js"; ...
export async function registerAll(dispatch, deps) { core.register(dispatch, deps); ... }
```
每个系统组必须导出 `index.js`：
```js
export default {
  register(dispatch, deps) {
    dispatch.register(10003, handler, { status: "implemented", path: "systems/core/enter.js" });
  }
};
```
handler(ctx)：返回对象 → 同 id 回包（缺省字段自动补齐）；返回 null/undefined → 不回包。ctx 字段见 `src/systems/dispatch.js` 头注释。`ctx.player` 在进入角色后有效，`ctx.player.state` 持久化；修改后调用 `ctx.store.savePlayer(ctx.player)`。
- 系统组不得注册 auth 段（10000/10002/10004/10005/10006/11716，ws 网关负责；10003 只由 core 组注册一次）。
- 上报类（若落在自己 id 段）一律 success。
- 每个已实现系统至少 1 条写+读一致性测试（Node 测试或脚本，放 `private-server/test/systems/`）。
- 状态只能标 `implemented/partial/stub`，并确保实际注册表导出脚本能读到 `status/path`。

### 2.7 宿主 shim — `local-host/shim/index.js`
- 浏览器环境：提供 `createHostShim({ window, localStorage, location, log })`，在 loading 前注入 `bl`、`wx`、`SQSDK`、`SQSubscribeSDK`、`sdkObj`、`globalThis.isBilibili`、`bclfdayin`、`xknetprint`。
- 也要有 Node 可导入版本供测试：`export function createShim(env)`。
- 契约严格按 `integration/verify-dsh/CONTRACTS.md §5`。`SQSDK.login(info, ok, fail)` 回调 `{uid:"100001", token:"local-token-100001", pid:"823", gid:"1023513", openid:"open-100001", user:{uid:"100001"}}`。
- `bl.request` 对所有外网域名返回本地成功（不发请求）；`bl.login` 本地回调。日志中不得出现任何真实外网请求。
- 测试：Node 下加载/模拟 `app/gamebridge.js` 顶层不报错；`SQSDK.login` 回调 shape 正确。

### 2.8 runtime spike — `local-host/`
- 目标：网页启动壳加载 `指尖像素城/app/`，在断网/仅本地下走到游戏登录页并登录（登录数据本地）。
- 产出：`local-host/server.js`（静态服务 `app/` + `/formal/**` 映射到资源，或直接复用 `private-server` 的静态路由）、启动页 `local-host/web/index.html`、`local-host/spike/REPORT.md`（可行性、运行命令、缺口、证据）。
- 必须处理：`window.__isWebviewMain`/`isWebviewSubContext`（`blapp-adapter` 会判断）、`wx === bl`、`require`（CommonJS 路径）、`wx.loadSubpackage`、canvas/WebGL、`GameGlobal`、`localStorage`。不允许真实外网。
- 若浏览器不可用/装不上：如实记录失败证据，并交付一个本地“最小客户端模拟器”脚本（可驱动完整登录链路）+ 可复现说明。

## 3. 默认端口

HTTP `8088`、WS `9001`（可用 `--http-port/--ws-port` 或 `HTTP_PORT/WS_PORT` 覆盖）。启动：
```bash
cd <server-root>/private-server && node src/main.js
```
（integration-worker 另做 `integration/start.sh` 一键脚本，负责依赖检查、端口、日志。）

## 4. 汇报格式（最终消息必须包含）

```
[done] <任务名>
改动：<文件路径列表>
测试：<命令> → <真实输出摘要>
未决：<缺口或 none>
```
遇到无法完成的部分也要明确说明并给出已完成范围。
