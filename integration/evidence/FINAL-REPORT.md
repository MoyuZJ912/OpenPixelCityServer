# 指尖像素城本地私服 · 最终交付与独立验收报告

时间：2026-12-20 18:26 初稿，2026-12-20 21:10 最后更新（Asia/Shanghai）
工作目录：`<server-root>`

> **最新状态（2026-12-20 21:10）**：live server 当前 registered=301；`private-server` 全量测试
> 193 项（192 pass / 1 skip / 0 fail）；local-host 测试 32 pass；coverage implemented 262 / partial 45 / stub 1188 / unhandled 7，
> 矩阵 implemented+partial 307（B2 PASS）；`ws_client` ALL_OK 14、audit 70/70、kova 27/27。
> 已新增本地宿主账号门/多存档、3× 最小渲染倍率、日志默认隐藏、本地支付确认弹窗；
> 本地假支付 11117/11122/21100、充值页 P0/P1/P2 与 212xx 总商店；160xx 主线冒险；
> 新账号引导/16030 任务/16500 领地；主招募 12700/12701 与符文/魔宠/圣物子页 12702-12709、12720-12722；
> 13414-13418/12015-12016 主城怪 Dmbl 链；主城建筑 133xx（修复/升级/队列/结算/加速/取消/新建/移动/背包/产出/英雄进驻）；
> 区域解锁 13324-13326；大世界角色活动（Travel 16300-16309 主路径）。
> 可选后续：12710/12711 当前客户端不可达；Travel 16305 暂无触发源；部分 P2 活动配置无实例；建议真机 UI 点击验收。

> 说明：正文为分阶段记录，章节数字为当时快照；以本顶部状态块和 `integration/coverage-matrix` 的当前导出为准。

蜂群：16 个 `custom-deepseek-2/deepseek-flash`（DeepSeek-V4.1-Flash）reasoning_effort=high 子代理
（codec、ws-auth、http-gateway、config-loader、storage、host-shim、runtime-spike、protocol-coverage、
systems-core、systems-battle、systems-social、systems-economy、integration-worker、verifier-1、verifier-2、verifier-host），
本会话主代理负责裁决、集成修复与独立复核。

## 1. 结论（如实）

- 可运行服务端已交付：HTTP 8088 + WS 9001（独立端口），一键启动/停止/状态/重置脚本齐备，当前正在运行。
- 协议级“本地启动→登录→选服→选角→进主城”已打通并多次独立验收；移动浏览器 已实测到主城 UI（见第 10 节）：
  `integration/verify-dsh/ws_client.mjs --port 9001` → ALL_OK 14；`local-host/spike/mini-client.mjs` → ALL_OK；
  `integration/kova-verify/run.mjs`（自带独立编解码）→ 27 PASS / 0 FAIL。
- 1502 个 C→S 协议全部有覆盖结论：implemented 151 / partial 38 / stub 1306 / unhandled 7。
  183 个系统组 handler 由业务组实现（其中 6 个 ws-auth 由网关特判），其余 stub 由 dispatcher 返回 schema 合法的默认包；
  7 个 unhandled 是 s1toc2 无回包 schema 的 cs-only id。**不把 stub 冒充 implemented。**
- 宿主接管：`bl`/`wx`/`SQSDK`/`SQSubscribeSDK`/`sdkObj` 全部本地实现，37/B站/上报/支付/弹窗接口本地 success，
  零外发（假 fetch/XHR/WebSocket 计数 0）。
- 数据库持久化：账号/角色/背包/货币/英雄/任务/邮件/公会/好友/聊天/签到/抽卡等写后重启一致。
- **无头环境限制**：真实可视客户端 UI（登录页→点选进主城）在无头软件 GL 下因 GPU 进程/WebGL context 崩溃、
  Cocos shader 编译失败而白屏；页面加载、shim 注入、SQSDK.login 回调与 ip/addr、serversV15、notices 本地重写
  均已实测成功且零外发。支持硬件 GL 的移动浏览器已实测进入主城并显示 UI；无头软件 GL 不能替代真机。

## 2. 关键数字

| 项目 | 结果 |
|---|---|
| CDN 完整性 | `SHA256_OK`；pull_remote verify native 15103/15103、bytes 1300700276；remote 15118 文件；server_root 199 文件 |
| 协议表 | c1tos2 1502 / s1toc2 1634 |
| 覆盖矩阵 | implemented 151 / partial 38 / stub 1306 / unhandled 7；registered handlers 183（矩阵 implemented+partial 189，含 ws-auth 6）；B2 PASS |
| private-server 测试 | 97 pass / 0 fail / 1 skipped（`node --test`） |
| local-host shim 测试 | 11 pass / 0 fail |
| Kova 独立验收 | 27 PASS / 0 FAIL |
| verifier-1 run-all | codec 25/25、config 12/12、storage 29/29、http 38/38、wsLe 7/7、wsMain 16/16、wsLimit 16/16、wsRestartMain 8/8、wsRestartLimit 9/9 |
| verifier-2 systems audit | 70 PASS / 0 FAIL |
| verifier-host | shim 21/21、static 13/13（1 WARN 已修复为黑洞）、host server 19/19（历史） |
| ws_client（真实 LE 帧） | ALL_OK 14 |
| mini-client | ALL_OK（最新 ALL_OK 15/16，取决于是否已有角色分支） |

## 3. 交付物

- `private-server/`：服务端（src/codec、ws、http、config、storage、systems/{core,battle,social,economy}、tools）。
- `local-host/`：本地宿主启动壳（server.js、web/{index.html,main.js,preload.js,require.js,boot.js}）、shim、spike 报告、
  mini-client、浏览器探测。
- `client-patched/`：由 `integration/patch/patch-client.mjs` 生成的可重复补丁副本（server 指向本地）。
- `integration/`：start.sh/start-all.sh/stop.sh/status.sh/reset-data.sh、README.md、patch/、coverage-matrix/、
  verify-dsh/、verify-swarm/、kova-verify/、evidence/、protocol-usage/。
- 协议覆盖矩阵：`integration/coverage-matrix/coverage-matrix.json` / `.md`、`group-guide.md`。
- 测试证据：`integration/evidence/`（kova-acceptance.md/json、server-run*.log、verify-swarm-base-runall.log 等）、
  `integration/verify-swarm/{base,systems,host}/REPORT.md`、`local-host/spike/REPORT.md`、`local-host/logs/`。

## 4. 启动与回滚

```bash
cd <server-root>
bash integration/start.sh        # HTTP 8088 / WS 9001
bash integration/start-all.sh    # 另起本地宿主页面 8090
bash integration/status.sh
bash integration/stop.sh
bash integration/stop.sh && bash integration/start.sh   # 重启保留数据
bash integration/reset-data.sh --yes                    # 备份后清空存档
```

原镜像 `指尖像素城/` 未改动；回滚只需停止服务并删除 `private-server/data/`、`client-patched/`、`integration/.run/`。

## 5. 协议/帧格式最终结论（经源码复核）

- 全部整数/长度/帧头：**小端**（CCByte `$curEndian=!0` 传给 DataView littleEndian）。
- C→S：`[totalLen:u32 LE = 3+codecLen][id:u16 LE][seq:u8][codec]`，整帧 `encodeByKey(key,32,32)`。
- S→C：`[totalLen:u32 LE = 2+codecLen][id:u16 LE][codec]`，**无内层 id**，整帧 `encodeByKey(key,32,32)`。
- 首包 10006 用 **key=1** 发送 `{s2e3q=39,k2e3y=22}`；之后 key=22、seq 从 39 起。
- 10003 不在 c1tos2，由服务端在 10005 成功后主动推送。
- 早先 `integration/verify-dsh/CONTRACTS.md` 的“大端/无 seq/S→C 内层 id/key 固定 22”为错误描述，已修订；
  `frame_sim.mjs`、`ws_client.mjs` 已同步修订并通过；`integration/verify-dsh` 的旧报告结论以各 REPORT 末尾
  “2026-12-20 15:45 协调者收尾复跑”为准。

## 6. 已知限制

1. 无头浏览器可视 UI 受软件 GL 环境限制（GPU 进程 exit_code=11 → context lost → shader 编译失败）；支持硬件 GL 的移动浏览器已实测到主城 UI。
2. 1311 条协议为 dispatcher 通用占位（schema 合法默认回包），33 条 partial、7 条 cs-only 无回包；未实现玩法未做声称。
3. 支付/充值协议按本地策略返回禁用提示（11117/11122）或固定成功（21100），不接真实支付。
4. 部分活动/公会数值为本机可玩简化（详见各 systems worker 汇报与 verifier-2 报告）。

---

## 7. 本地开放（2026-12-20 16:25 更新）

- 已把网页版本地宿主与服务端绑定到 `0.0.0.0` 并重启，当前运行中：
  - 网页版游戏：`http://127.0.0.1:8090/`（本地浏览器）或 `http://<lan-ip>:8090/`（局域网/同机可用）
  - 服务端 HTTP：`http://127.0.0.1:8088/`（0.0.0.0:8088）、WS：`ws://127.0.0.1:9001/`（0.0.0.0:9001）
- `local-host` 代理 `/api/serversV15` 时新增 `x-forwarded-host` 透传，服务端据此返回浏览器可达的 WS 主机名
  （127.0.0.1 访问返回 127.0.0.1；局域网 IP 访问返回该 IP；已实测两种 Host 头均正确）。
- `integration/start-all.sh` 的 `XK_HOST_BIND` 默认改为 `0.0.0.0` 并传 `--host`；启动输出同时打印 127.0.0.1 与局域网地址；
  需要仅本机可访问时用 `XK_HOST_BIND=127.0.0.1 bash integration/start-all.sh`。
- 重写 `local-host/web/preload.js` 的未知外网 WebSocket 为本地黑洞（允许同主机/回环/akbing → 本地），
  host 静态审计由 13 PASS/1 WARN 变为 **14 PASS / 0 WARN**。
- 手机浏览器实际打开方式：在手机浏览器输入 `http://127.0.0.1:8090/`；若被系统限制，改用 `http://<lan-ip>:8090/`。
  当前无头环境未自动打开浏览器；页面与服务端已就绪。

---

## 8. 真机浏览器接入修复（2026-12-20 16:35）

用户用手机浏览器（Adreno 740 硬件 GL）打开 `http://localhost:8090/` 后，能执行到 serversV15/WS 连接，
但一直提示“维护中”（E205/E204）。根因与修复：

1. **10000 回包版本号**：客户端 `lgctrl.ts` 发送 `c2l3ient_ver = BC1CN_VER("1.3.46")`，但 `bc1p10000r`
   把回包与 `BC1CN_SER_VER("93")` 比较；此前服务端回声 1.3.46 → 必然弹“版本维护中”。
   已改为 `private-server/src/ws/gateway.js` 的 `SERVER_PROTO_VER="93"`（成功/失败回包都返回 93）。
   注意：这不是回声；`CONTRACTS.md`/测试客户端已同步修正，测试默认发送版本改为 1.3.46。
2. **`i.offCanplay is not a function`**：host-shim 的 `createInnerAudioContext` 缺少 `on/offCanplay` 等方法，
   且 preload 的 `ensureMethod` 不会覆盖已存在函数。已改为 preload 强制安装浏览器版
   `bl.createInnerAudioContext` / `bl.createVideo`（含完整 on/off 事件族），覆盖 host-shim 的简化实现。
3. 已重启服务；`ws_client --port 9001` 复测 ALL_OK 14，网关测试 4/4 通过。手机浏览器刷新页面即可加载修复后的 JS。

期间另确认：`integration/start-all.sh` 默认绑定 `0.0.0.0`，`serversV15` 通过 `x-forwarded-host`
返回浏览器可达的 WS 主机（localhost/127.0.0.1/局域网 IP 均已验证）。

---

## 9. 真机浏览器 78% 加载卡住修复（2026-12-20 16:40）

用户刷新后能登录并进入角色（服务端日志 `enterPlayer`），但加载进度 78% 时 console 报
`Cannot read properties of undefined (reading 's2c3ene_id')`。

- 根因：`dmblctrl.bc1fNetConnect()` 自动发送 `12016`（战斗/布阵团队数据，请求里带
  `s2i3gn=gameShow(99)`）；此前 12016 由 dispatcher 通用占位返回 `l2i3st=[]`。
  `bc1p12016r` 在 `s2i3gn!=gameShow` 时走 `bc1fopdmblv(c.l2i3st=[])` →
  `bc1fozlwpDmSucc([])` 读取 `c[0].s2c3ene_id` → 崩溃，进程卡在加载界面。
- 修复：新增 `private-server/src/systems/social/dmbl.js`（由 social/index.js 注册）：
  - `12016` 按请求 `t2y3pe_list` 返回对应数量的条目，`s2i3gn=99(gameShow)`、空队伍，客户端置 `s=true`
    跳过自动打开战斗视图；`xkaSignM` 写入空队伍，主城继续加载。真实战斗队伍尚未实现（partial）。
  - `12015` 发起战斗/布阵：明确返回 `c2o3de=0 + m2s3g="本地私服：战斗/布阵尚未开放"`，避免以空数据进入战斗。
- 已验证：`12016` 回包 3 条目（t2y3pe 14/4/31，s2i3gn 全 99），可正常编码；`12015` 返回失败提示。
- 覆盖矩阵更新：implemented/partial 等数字见 `coverage-matrix.md`（新增 2 个 partial handler），B2 PASS。

---

## 10. 78% 二次根因与主城建筑（2026-12-20 17:20 补记）

### 10.1 78% 加载卡住二次根因：缺 11101 主动推送

在上节 12016 修复后，用户手机仍停在 78%。服务端补齐后确认客户端加载链 `NxkLoadConst.CXkNeedPros=[11101,13300,16010]`：
- 客户端登录进角后不会主动发 11101，但加载控制把 11101 记为必收协议；
- 缺 11101 时 `pInfo` 为空，78% 卡住，后续 22040 等读 `pInfo.p2l3ayer_id` 还会抛错；
- `private-server/src/ws/gateway.js` 的 `enterGamePush` 在 `10003` 后新增 `pushProtocol(session, 11101, ...)`，主动推送玩家信息。
移动浏览器 刷新后已通过 78% 并进入主城 UI。

### 10.2 主城建筑：13300 之前是空数组

> 以下为 17:20 时点的临时重建（33 个建筑、推导坐标）；现已被第 11 节官服真实 13300 回包取代。

- 主城进入后客户端发 `13300`；该 id 属于 battle 组但此前由 dispatcher 通用占位返回 `architectures: []`。
  客户端 `xkfMakeBuildInfos([])` 得到空表，地图上没有任何建筑节点。
- 客户端主城地图数据 `thimap/101/mapdata`（xkedit import pack，uuid `b3Wosem2pMorMI4TLEuC8y`）已在客户端包内找到，
  `tilestatus` 的 100×100 网格中 `(status&3841)===1` 为可建造格（2390 格）。初始镜头中心约在网格 (62,61)。
- 官方初始建筑的固定 uid 从客户端引导配置 `g4u5ide_cfg` 的节点路径中恢复：
  `staticfloor/101=传送阵、103=冒险者公会、107=集市、111=城堡、113=住房、117=仓库、120=建筑工坊、130=稻田、133=生命雕塑`。
- 新增 `private-server/src/systems/battle/city-data.js` / `city.js`：
  - `13300` 返回 **33 个初始建筑位**，uid 101-133，level=0/state=0（官服开局废墟），direction=1；
  - uid 101-133 中其余 24 位按“类型 1/2/5 建筑各一个 + 稻田(4001)”补齐，正好 33 个；
  - 坐标由 `tilestatus` 可建造格自动排布，33 个矩形互不重叠且全部落在可建造格；
  - 建筑数据存入 `player.state.battle.city`，后续可接修复/升级写协议。
- 新增 `private-server/src/systems/core/city.js`：`13304`（build_rate=0，即客户端 (10000-0)/10000=1 正常速度）、
  `13307`（settled_hero_count=0、hero_count=当前英雄数、build_arch_count=已完成建筑数、arch_count=33）。
- 新增 `private-server/src/systems/economy/officer.js`：`16500` 由占位 `i2d=0` 改为 `i2d=1`。
  这同时修复了 `bc1p16500r` 的 `ofData[0].upgrade` 崩溃（ofData 从 1 开始）和“领地等级”显示 0 的问题。

### 10.3 验收

- 以下为 17:20 时点的重建数据验收；官服真实数据替换与最终复验见第 11 节。
- `cd private-server && node --test`：**95 pass / 0 fail / 1 skipped**（core 测试的 core handler 数更新为 44，
  battle 期望表加入 11501/13300，serversV15 测试改为平台 pf=xkbeta、ms={xkbeta:100}）。
- `node integration/verify-dsh/ws_client.mjs --port 9001`：**ALL_OK 14**。
- 业务探测：`16500` 回 `i2d=1`；`13300` 回 33 个建筑且可解码；`13307` 回
  `{settled_hero_count:0,hero_count:1,build_arch_count:0,arch_count:33}`；`13304` 回 `{build_rate:0}`。
- `integration/kova-verify/run.mjs`：**27 PASS / 0 FAIL**。
- `integration/verify-swarm/systems/audit.mjs`：**70 PASS / 0 FAIL**，B4 全 178 个注册 id 回包合法（17:20 时点；最终 183 见第 11.5 节）。
- `node integration/coverage-matrix/generate.mjs` + `check-consistency.mjs`：B2 PASS；
  当时 **implemented 151 / partial 33 / stub 1311 / unhandled 7**，系统组注册 178，
  矩阵 implemented+partial 184（含 ws-auth 6）。
- 说明：客户端包内没有官方 **13300 初始回包原文**（初始坐标/额外住房/仓库副本等不在客户端资源里）。
  上面 33 个建筑是“客户端引导 uid + 官方地图可建造格”恢复的可用初始状态；如要 100% 还原官服初始 13300，
  需用带官服登录态的客户端抓包（当前 local-host 的 `bl.login` 是本地 token shim）。主城可视建筑待用户下次刷新页面确认。

---

## 11. 官服真实 13300/16500 抓取与 Laya/V8 调试口（2026-12-20 18:24 补记）

### 11.1 调试口

- B 站小游戏的可见 View 是 `com.bilibili.lib.laya.LayaSurfaceView`，游戏 JS 运行在 Laya 的原生 V8 Host 中；
  进程里的 `android.webkit.WebView` 是预加载 JsCore/壳页面，不是游戏本体。因此早期基于
  `WebView.setWebContentsDebuggingEnabled` 的 LSPosed 模块（`com.lab.webviewdebug`）没有产生可用的游戏调试端口，
  该模块已卸载，旧实现保留在 `official-capture/lsposed-wvdebug/` 仅作参考。
- 做法：Frida attach 到 `tv.danmaku.bili:web`，取 `com.bilibili.lib.laya.Host`（hostId=1），调用
  `configV8Inspector("biligame0ff341cf31bf285e", "指尖像素城")` 和 `V8Inspector.start()`。
  这会启动客户端的 V8 inspector server，监听 Android 抽象 Unix socket
  `@webview_devtools_remote_biligame0ff341cf31bf285etv.danmaku.bili<pid>_devtools_remote`。
- `/json/version` 返回 V8 6.5.254.28；`/json` 返回 target id=1，标题
  `指尖像素城[...](powered by bilibili)`，WebSocket 地址 `ws://localhost:4000/devtools/page/1`。
  本机通过 `official-capture/unix_tcp_proxy.py` 把 `127.0.0.1:4000` 转发到该抽象 socket；
  当前 `http://127.0.0.1:4000/json` 可用，CDP `Runtime.evaluate` 已能执行。
- 这个调试口依赖游戏进程（本次 pid=27803）和 proot 里的转发进程存活。游戏重启后需要重新用 Frida 打开
  inspector，socket 名中的 pid 也会变化。当前 Frida server 仍在运行；SELinux 为 Permissive（proot 转发进程访问
  应用 socket 所需），调试完成后可执行 `setenforce 1` 恢复 Enforcing。

### 11.2 抓包文件

- `official-capture/official-frames-20261220-181632.json`：官服登录期间 500 帧协议收发（包装
  `net.$respondCbs` 和 `net.outDatas` 捕获）。
- `official-capture/official-13300-20261220-181657.json`：主动重发 13300 的完整回包。
- `official-capture/official-mainline-20261220-181934.json`：主动读取
  16000/16010/16020/16030/16100/16200/13304/13307 的回包。

### 11.3 已替换到私服

- `13300`：官方回包 38 个建筑位，uid 101-138，全部 `state=1`；`uid 112`（id 2006 招募）`level=1`，其余 level=0；
  坐标/字段原样写入 `src/systems/battle/city-data.js`。`CITY_VERSION=2`、`nextUid=139`，旧 33 位重建被覆盖；
  旧存档在下一次 13300/13307 请求时自动迁移。
- `13307`：按官服语义（客户端 `xkaLeftD` 使用 `heroN1/heroN2=settled_hero_count/hero_count`、
  `buildN1/buildN2=build_arch_count/arch_count`）修正为 `build_arch_count=0`、`arch_count=1`；
  旧实现把 `arch_count` 当成建筑总数（33/38）是错误的。`settled_hero_count=0`，`hero_count` 读当前英雄数。
- `16500`：返回官服真实回包 `i2d=1`、`t2a3sk_list=[{204,5},{203,0},{202,0},{201,0}]`、`t2a3sk_gain=[]`。
- 说明：上述是 3451 服当前账号的 13300/16500 回包，不是新号模板；`uid 112` 的 1 级反映账号当前进度。

### 11.4 主线/成就回包与接入状态

- `16000`：`{g2u3ard_id:0,c2i3ty_id:1,c2h3apter_id:0,t2a3sk:[],r2e3ward:[],b2u3y_times:0,s2e3conds:0}`；
  已接入 `src/systems/battle/guide.js`（官服初始空守卫，partial）。
- `16010`：`{t2r3igger_list:[{i2d:100080}]}`；已接入 `battle/guide.js`，按
  `player.state.battle.guides.completed` 过滤；`16011` 记录引导完成（后续引导链未抓全）。
- `16020`：`{l2i3st:[]}`；已接入 `src/systems/core/task.js`（官服初始空列表，partial）。
- `16200`：`{l2i3st:[],t2a3sk_list:[{mapping:501,val:5},{mapping:1501,val:19},{mapping:4601,val:8085},{mapping:1417,val:1},{mapping:1201,val:1}],l2e3v:0,e2x3p:0}`；
  已按官服初始值接入 `core/task.js`（静态，partial；领奖/写协议未实现）。
- `16030`：`{sign:1,task_list:[{id:101,value:2,target_value:2,status:1}]}`
- `16100`：完整每日活跃任务列表（见抓包文件）
- 16030/16100 的本地动态实现（`core/task.js`）之前已存在，仍按玩家状态计算，未用官方静态回包覆盖。
- `13304`：`{build_rate:0}`；`13307`：`{settled_hero_count:0,hero_count:5,build_arch_count:0,arch_count:1}`
- 卡池 23454-23457 已在 `wish.js` 实现；主线写协议（16001/16003/16005-16008/16013/16021/16022 等）
  仍为 dispatcher 占位；本批新增的 5 个读/引导 handler 均为 partial。

### 11.5 当前验收

- 私服已重启，registered handlers=183。
- `cd private-server && node --test`：**97 pass / 0 fail / 1 skipped**（共 98 项）。
- `node integration/verify-dsh/ws_client.mjs --port 9001`：**ALL_OK 14**。
- `node integration/kova-verify/run.mjs`：**27 PASS / 0 FAIL**。
- `node integration/verify-swarm/systems/audit.mjs`：**70 PASS / 0 FAIL**，183 个注册 id 回包合法。
- `node integration/coverage-matrix/generate.mjs` + `check-consistency.mjs`：PASS，
  **implemented 151 / partial 38 / stub 1306 / unhandled 7**，registered=183，
  matrix implemented+partial=189（含 ws-auth 6）。
