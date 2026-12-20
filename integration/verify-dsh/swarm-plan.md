# 指尖像素城本地私服 · 蜂群分工与派工单（Lynx 使用 native_swarm 执行）

版本：2026-12-20 · 编制：DSH Ibis · 执行席位：Antigravity Lynx（`native_swarm`，至少 12 个 `gemini-helium-xhigh` worker）
依据：`HIVE-HANDOFF.md`、`指尖像素城/OFFLINE-SERVICES.md`、`integration/verify-dsh/CONTRACTS.md`（DSH 实测推导，优先级高于 HANDOFF 字面描述）。

## 0. 全局约束（每个 worker brief 必须原文带上）

1. **不碰原始镜像**：`指尖像素城/` 只读；所有产出写入 `private-server/`、`local-host/`、`client-patched/`、`integration/`。
2. **写范围互斥**：每个 worker 只写自己拥有的目录；`integration/verify-dsh/` 归 DSH，禁止修改；`integration/` 根目录（启动脚本、总 README）由 coordinator 或 integration worker 写。
3. **帧格式硬约束**（见 `CONTRACTS.md` §2）：
   - C→S：`[totalLen:u32 BE=2+codecLen][id:u16 BE][codec]`，整帧「前 32 字节 XOR + 剩余部分末尾 32 字节 XOR」；无内层 id、无序号字节。
   - S→C：`[totalLen=2+2+codecLen][id:u16][id:u16][codec]`（**payload 首部多一个内层 id**），整帧同法 XOR。
   - 握手 10006 被客户端解成 `s2e3q=39, k2e3y=22` → **全局 XOR key 固定 22**，不得自选。
   - `CCByte.encodeByKey(key,front,back)` = 先 XOR 前 `min(front,len)` 字节，再 XOR「剩余部分」末尾 `back` 字节（可重叠→抵消；长帧中间不清）。
   - int64：发客户端必须是 `"高~低"` 字符串（`CH(str).split("~")`，JS number 会变 0），低 32 位在前（`setUInt(lo), setInt(hi)`，大端）；收包解析同时接受 both。
   - `string`：`u16 长度 + UTF-8`；`array`：空 `u16=0`，非空 `i16 长度 + 逐项 fields`；`decompress` 读完后 `rdpos` 必须不超 `wtLen`。
   - 服务端一帧一次 send；`10002` 必须回 `{t2i3me:uint32=now}`；C→S 长度异常时按 totalLen 跳过恢复，不断连。
4. **协议表**：`指尖像素城/_meta/xkpro.decoded.json`（`c1tos2` 1502、`s1toc2` 1634）。字段名混淆名原样使用。表里没有的 id 不能发。
5. **登录成功标志**：`10000.c2o3de==1` 且 `c2l3ient_ver` 回声；`10004.c2o3de==1`；`10005.c2o3de!=0`；`11716.c2o3de!=0`；角色列表项 `{p2l3ayer_id(int64 字符串), n2a3me, s2e3x, l2e3vel, r2e3g_time}`。
6. **不准外发**：上报类（`8rn4u.com`、`bilibili.com`、`biligame.com`、`37.com.cn`、`shanyu`、`37hwin`）一律本地 success/空数据；断网可运行。
7. **诚实标注**：未实现的协议标 `unhandled/stub`，不准把固定回包写成 implemented；测试证据真实可复现。
8. **完成标准**：每个 worker 汇报 `[done] <任务> / 改动路径 / 测试命令与输出 / 未决项`；coordinator 汇总到 board，DSH 用 `integration/verify-dsh/` 做黑盒验收。

## 1. 阶段目标

- **P0 打通**（验收 A2–A7、A10）：`start` → HTTP(静态+业务) → WS → 10006 → 10002 → 10000 → 10004/11716 或 10005 → 10003 → 主城首轮业务包。
- **P1 宿主**（A8、A9）：断网下 `local-host` 加载客户端到登录页，`SQSDK.login` 本地回调。
- **P2 覆盖**（B1–B5）：1502 条 C→S 矩阵化；核心系统真实实现，其余明确 stub。
- **P3 业务**（C1–C7）：核心系统写后读一致性 + 持久化；战斗/社交/抽卡/商店/活动/上报。
- **P4 交付**（D）：一键启动/回滚/README/证据。

## 2. Worker 分组（15 个，全部 `gemini-helium-xhigh`）

| # | worker | 拥有路径（不可越界） | 任务 | 验收 |
|---|---|---|---|---|
| W01 | codec | `private-server/src/codec/` + `private-server/test/codec/` | 按 `xkpro.decoded.json` 生成 pack/unpack（全部 9 种类型）；帧 build/parse（C→S 与 S→C 两种，含内层 id 与两次 XOR 语义）；int64 `"h~l"`；往返单测覆盖 1502 c1tos2 + 1634 s1toc2 全表 schema 随机数据 | 单测全绿；与 `integration/verify-dsh/frame_sim.mjs` 的向量一致（key=22） |
| W02 | ws-auth | `private-server/src/ws/` | WS 网关：连接即发 10006（key=22）；10002 心跳；10000 登录（解析 `j2s3on`、校验/回声 `c2l3ient_ver`）；10004 创建角色→11716；10005 进入→10003；会话/踢下线/重连/账号绑定 | 用 `node integration/verify-dsh/ws_client.mjs --port <ws端口>` 全 PASS |
| W03 | http-gateway | `private-server/src/http/` | `ver.json`/`config/*.bin`/`remote/**`/`xkbilibilicode.jpg`/`xkclubimg.png` 静态路由（映射 `server_root/`、`remote/`、`external/`）；`/ip/addr`、`/serversV15`、`/notices`（签名 md5 校验）；返回本地 WS（`h:127.0.0.1,port:<ws>,isWss:false,wss:false,wh:0`） | curl 证据：ver.json 与原文逐字节一致（chkVer 为空），197 个 config 可读，serversV15 结构合法 |
| W04 | config-loader | `private-server/src/config/` | `getUTF8OfKey(4648)` 解密 197 个 `.bin`（优先 `server_root/config/`）；按 `bc1cngamecfg`+`bc1cnbegincfg` 建索引；类型校验；数据访问 API | 197/197 解密为 JSON；7 个更新表取自 server_root |
| W05 | storage | `private-server/src/storage/` | 账号/uid/token、角色列表、背包/货币/任务/邮件/英雄等状态持久化（`node:sqlite` 或 JSON 文件，重启恢复）；重置/测试账号 | 重启后 10000 `p2l3ayer_list` 与数据保留 |
| W06 | systems-core | `private-server/src/systems/core/` | 主城首轮业务协议（以真实 trace 为准）+ 玩家/英雄/背包/装备/任务/邮件；每个协议 handler 注册到统一 dispatch 表 | 进入主城后首轮 C→S 全部合法回包；核心读写一致性 |
| W07 | systems-battle | `private-server/src/systems/battle/` | 战斗/关卡/竞技场/爬塔/Boss/远征协议 | 发起+结算回包合法，写后读一致 |
| W08 | systems-social | `private-server/src/systems/social/` | 公会/好友/聊天/排行/联合作战 | 同上 |
| W09 | systems-economy | `private-server/src/systems/economy/` | 商店/抽卡/活动/福利/充值(禁用或成功)/签到/任务奖励 | 购买/领取后数据变化且持久化 |
| W10 | protocol-coverage | `integration/coverage-matrix/`（与 W01 的 codec 交互只读） | 生成 1502 条 C→S 覆盖矩阵；从服务端代码实际注册表提取已实现集合比对；找遗漏并回报 coordinator 分派 | 矩阵 1502 行、状态真实、与代码一致；输出 `coverage-matrix.json/md` |
| W11 | host-shim | `local-host/shim/` | `bl`/`wx`/`SQSDK`/`SQSubscribeSDK`/`sdkObj` 契约按 `CONTRACTS.md` §5；`bl.request` 本地化（上报类 success）；本地登录 `uid/token/pid=823/gid=1023513/openid/user` | 在 Node 或浏览器下跑 `gamebridge.js` 顶层不报错；`SQSDK.login` 回调 shape 正确 |
| W12 | runtime-spike | `local-host/` | 浏览器/WebView 启动壳：静态服务、子包加载、`wx.loadSubpackage` 兼容、`settings.server` 指向本地、XHR/fetch 域名重写（`xk-cn-reg`/`cdn-dhxk`）；无 chromium 需说明载体方案 | 打开页面到登录页（无外网）；记录 spik e 结论与缺口 |
| W13 | verifier-1 | `integration/verify-swarm/codec-auth/` | 独立复核 codec 与 ws-auth：用 `ws_client.mjs` 跑 A5–A7，随机生成各类型数据做 codec 往返；写结果 | 结果粘贴 board；发现的问题列路径+复现命令 |
| W14 | verifier-2 | `integration/verify-swarm/systems/` | 独立复核 W06–W09：抽查 handler 回包合法（按表反解）、写后读、未注册包不崩 | 同上 |
| W15 | verifier-3 | `integration/verify-swarm/host/` | 独立复核 W11–W12 + A9 无外发（代理日志）+ A10 持久化 | 同上 |

> 说明：W05 storage 可与 W01/02 并行；W06–W09 依赖 W01/W02/W03/W04/W05 的接口契约，但代码目录独立。协调者先让 W01–W04 + W11/W12 + W05 起跑，W06–W09 在 dispatch 注册机制确定后启动；W10/W13–W15 持续跑。
> runner 需在 coordinator 的 board 上维护接口约定（模块名、dispatch 注册函数名、storage API 名、端口默认值），所有人以 board 为准，禁止私自改别人的文件。

## 3. 每个 worker 的 brief 模板

```
任务：<Wxx 名称>
拥有：<路径>（只写这里）
禁止：指尖像素城/**、integration/verify-dsh/**、其它 worker 目录
必读：HIVE-HANDOFF.md、OFFLINE-SERVICES.md、integration/verify-dsh/CONTRACTS.md（§0 硬约束原文）
输入：<文件/数据>
产出：<文件、导出函数、测试>
验证：<命令>  证据写入 <路径>
汇报：完成时在 board 贴 [done] 任务/改动路径/测试输出/未决项；遇到歧义先查源码，仍不确定就在 board 提问。
```

## 4. 里程碑与验收门

| 里程碑 | 条件 | DSH 动作 |
|---|---|---|
| M1 | W01–W04 + W11 有单元测试 | 独立跑 `frame_sim.mjs` 对照、静态路由 curl、`ws_client.mjs` A5–A7 |
| M2 | W02/W03/W05 打通启动链 | 一键启动 + 断网 curl/WS + 重启持久化 → A2–A7/A10 |
| M3 | W12 host 到登录页 | A8/A9 断网端到端，截图/日志 |
| M4 | W06–W09 核心系统 | C1–C5 抽样 + B1–B5 矩阵一致性 |
| M5 | W10 + W13–W15 | DSH 汇总独立报告，列缺口 |

## 5. 立即可派的第一批（P0）

1. W01 codec → 先做，`ws_client.mjs` 与 `frame_sim.mjs` 可直接对照。
2. W02 ws-auth（依赖 codec 接口，可先用约定接口并行）。
3. W03 http-gateway（独立，立即）。
4. W04 config-loader（独立，立即）。
5. W05 storage（独立接口，立即）。
6. W11 host-shim（独立，立即，按 CONTRACTS §5）。
7. W12 runtime-spike（独立，立即）。
8. W10 protocol-coverage（只读提取，立即起）。
第二批：W06–W09（等 dispatch/storage 接口稳定）；持续：W13–W15。

## 6. 给 coordinator（Lynx）的明确指令

- 用 `native_swarm` 建 ≥12 个 worker（建议 15，覆盖 W01–W15），模型一律 `gemini-helium-xhigh`（不支持才 `gemini-helium-high`），不要用其它模型。
- 先检查 `agy usage` 配额；若配额不足，按 §5 优先级起最少的 P0 组并如实报告，不要换成别的模型。
- 每个 worker brief 必须原文包含 §0 硬约束，尤其帧格式三条；worker 写完必须在 board 贴 `[done]` + 测试输出。
- 协调者本人不写业务代码，只发任务、看板、验收；发现 worker 冲突立即按目录裁决。
- W01/W02 完成后立刻通知 DSH（房间消息），DSH 用 `node integration/verify-dsh/ws_client.mjs --port <ws端口>` 跑黑盒；WS 端口与启动命令请写进 `integration/` 的 README 并在房间公布。
