# verifier-2 独立复核报告 · systems（core / battle / social / economy）

- 复核范围：`private-server/src/systems/{core,battle,social,economy}/**` 业务协议；独立客户端、独立编解码、实际起服端到端。
- 复核时间：2026-12-20 15:15–15:24（Asia/Shanghai）
- 运行环境：Node v24.22.3、ESM、private-server 的 `ws` 依赖；非默认端口 `--http-port 18488 --ws-port 19401`；数据目录 `integration/verify-swarm/systems/tmp-data`（临时，跑完进程已停止，只有默认 8088/9001 的他人服务仍在跑）。
- 只写目录：`integration/verify-swarm/systems/**`。未改任何实现、测试或其它目录文件。

## 0. 结论

业务协议层当前状态可用性较好：

- **已注册 168 个唯一 id（implemented 151 / partial 17）全部有合法、可严格解码的同 id 回包**；全量 sweep 无 decode error、无 handler exception、无未捕获异常。
- **C 段**：主城首轮 9 个 id 全部合法回包；背包/货币/任务/邮件/英雄写+读通过；战斗发起+16803 结算推送+领奖通过；公会/好友/聊天/排行通过；签到/商店/抽卡/活动写后状态变化通过；上报类宿主 API success；支付 11117/11122/21100 均快速返回、不卡死。
- **B5**：未注册 id（有/无回包 schema）与坏帧不影响心跳，服务不崩。
- **A10**：重启后 10000 角色列表、英雄等级、背包物品、货币、公会、签到状态均保持。
- **发现 3 项跨系统 FAIL（同一根因）**：economy 使用 `player.state.economy.items` 影子库存/钱包，与 core 的 `player.state.core.bag/currency` 完全不通；签到/商店/抽卡写操作成功，但客户端读 11301/11312/11101 完全看不到奖励或消耗。见 §4.1。
- **代码审查**：1 个重复注册（11804）；无 ws-auth id 误注册、无 c1tos2 之外的 id；若干部署为 `implemented` 的固定回包/半占位 handler；`coverage-matrix` 产物仍是旧的（handlerCount=0），需协调者重跑。

**最终审计脚本结果：`total=70 pass=67 fail=3`**（3 个 FAIL 全部是 §4.1 的影子库存问题）。

## 1. 证据文件与复现命令

```bash
cd <server-root>/private-server
node --test test/systems/*.test.mjs        # 37 tests / 37 pass（见 out/systems-tests.log）

cd <server-root>/integration/verify-swarm/systems
node audit.mjs --http-port 18488 --ws-port 19401
# → out/audit-results.json、out/audit-final.log；SUMMARY total=70 pass=67 fail=3
node code-review.mjs                        # → registry-audit.json、out/code-review.log
```

审计脚本说明：

- `lib/codec.mjs`：**独立**实现字段/数组/int64/帧/XOR（不 import private-server 的 codec）。
- `lib/client.mjs`：独立 WS 客户端，首包 key=1 → 10006 → setUseParam(39,22) → 自动 10002；C→S `[3+len][id][seq][codec]`，S→C `[2+len][id][codec]`；每帧用 s1toc2 严格解码、codec 必须无尾随字节、帧 totalLen 必须与帧长一致。
- `audit.mjs`：起服（临时端口/数据目录）→ 登录/建角/进角/等 10003 → 重点 C 段 → C6/C7 → B5 → 重启（A10）→ 对 coverage-export 实际注册表**逐个 168 id** 发按 c1tos2 构造的最小 payload 并校验同 id 回包。
- `code-review.mjs`：真实调用四组 `register()`（记录重复/越界/ws-auth/状态），与 coverage-export 逐 id 比对 status/path。

证据：

| 文件 | 内容 |
|---|---|
| `out/audit-results.json` | 70 项 checks、全部调用、168 id sweep、持久化前后快照、服务器日志路径 |
| `out/audit-final.log` | 最终审计终端输出 |
| `out/systems-tests.log` | `node --test test/systems/*.test.mjs`：37 pass / 0 fail |
| `out/code-review.log` | 注册表审查输出 |
| `coverage-live.json` | 审计时实时 coverage-export 输出（168 registered） |
| `registry-audit.json` | 169 次注册/168 唯一 id、重复 1、越界归属 48、固定回包嫌疑 |
| `logs/server-run1-20261220072342.log` | 第一次启动日志 |
| `logs/server-run2-20261220072342.log` | 重启后日志（A10 第二次启动） |
| `tmp-data/store.json` | 重启后的持久化存档 |

## 2. 注册表核对（与 coverage-export 一致）

实时 `coverage-export.js` 输出（`coverage-live.json`，15:23）：

- c1tos2 = 1502，s1toc2 = 1634
- registered = **168**（全部有 s1toc2 回包 schema；implemented 151 + partial 17）
- 全表状态：stub 1327，unhandled 7（11603/11607/17104/21206/22208/23136/30010，均无 s1toc2）
- coverage 分组统计（按 group-assignment）：core 62（impl 54/partial 8）、battle 49（46/3）、social 23（17/6）、economy 34（34/0）、ws_auth 6（全 stub，ws 网关特判）

按“实际调用 register 的模块组”统计（code-review 结果，**与上表口径不同，均核对一致**）：

| 模块组 | register 调用 | 生效唯一 id | implemented | partial | 备注 |
|---|---:|---:|---:|---:|---|
| core/index.js | 40 | 39 | 31 | 8 | 11804 被 economy 覆盖后少 1 |
| battle/index.js | 30 | 30 | 27 | 3 | |
| social/index.js | 54 | 54 | 48 | 6 | 含 15000–15015、15300–15346 等 |
| economy/index.js | 45 | 45 | 45 | 0 | |
| 合计 | 169 | **168** | **151** | **17** | |

一致性：

- code-review 实际注册集合与 coverage-export 的 168 个 registered id **完全一致**：onlyMine=[]、onlyCov=[]、statusMismatch=[]、pathMismatch=[]。
- **ws-auth id（10000/10002/10004/10005/10006/11716/10001）注册数 = 0**；10003（纯推送）注册数 = 0；不在 c1tos2 的注册 id = 0。
- **重复注册 1 个**：`11804` 同时被 core 与 economy 注册，见 §4.2。
- 归属与 group-assignment 不一致 48 个（social 的 15000–15015/15300–15346、economy 的 18107/18108/18110/18111/18113/18115/18119/18121/18125/18126、11804）。social/js 文件头注明 15000/15300 段已由 lead 裁决归 social；这些不计为重复注册，但矩阵按 assignment 分组，故与模块归属不同。**唯一真正的重复是 11804。**

## 3. PASS/FAIL 清单（最终审计 70 项）

### 阻断/握手前置（独立客户端）
- PASS A2 起服（非默认端口 18488/19401、临时 data-dir）；结束时 `/health` = `{"ok":true,"http":18488,"wsPort":19401}`，进程存活、无 fatal。
- PASS A5 首包 10006（key=1 帧）解出 `{s2e3q:39,k2e3y:22}`；首条 C→S 自动心跳用 seq=39。
- PASS A6 10002 心跳；10000 登录 `c2o3de=1`、`c2l3ient_ver` 回声；10004 建角（pid `0~100001`）；10005 进角；收到 10003 `{t2i3me,o2p3en_time}`。

### C1 主城首轮（全部合法回包、extraBytes=0）
- PASS 16800（codecLen 78）、16850（46）、18101（91）、18102（116）、18117（30）、18121（171）、18128（16589）、18134（40）、23100（16）。

### C2 背包/货币/任务/邮件/英雄（core 闭环）
- PASS 背包读 11301（找到初始宝箱 30110101，type=3 uid=1 num=2）→ 11305 使用成功 → **11312 计数 2→1**（同时 11301 推送）。
- PASS 邮件读 11401（m1 未领取）→ 11404 领 m1（回包 i2d3s 含 m1）→ **11101 g2o3ld 1000→1200**（邮件资产 +200）→ 11401 m1 `c2o3llect_status=1`。
- PASS 任务 16100（每日登录任务可领）→ 16101 领取成功 → **16100 a2c3tive 0→10、i2s3_get=1**；16030 主线列表 518 条可读。
- PASS 英雄 12000 → 12003 升级成功 → **12001 l2e3vel 1→2**。
- FAIL ×3 跨系统奖励可见性（economy→core），见 §4.1。

### C3 战斗/关卡
- PASS 16800 读 → 16802 发起（dungeon 101 / guard 1010001，code=1）→ **16803 结算推送**（result=1、skip=1）→ 16805 领奖 code=1 → 16800 读回 **battle_times=1、guard=1010001、reward 含 1010001**。
- PASS 21600 竞技场读生成对手 → 21601 挑战 code=1 → **21609 结算推送**。

### C4 公会/好友/聊天/排行
- PASS 15303 创建公会（code=1）→ 15300 读回 id `0~1`/名称一致/成员 1 → 15301 成员含自己 → 15306 列表含该公会。
- PASS 第二账号建角（pid `0~100002`）→ 15002 申请 → 目标 15005 申请列表含自己 → 15006 同意 → 15000 好友列表含对方。
- PASS 11601 发送（code=1）→ **11606 回推** → 11602 历史包含该消息。
- PASS 15611 玩家榜（2 人）、15651 公会积分榜（含本公会）。

### C5 签到/商店/抽卡/活动（写后状态）
- PASS 11801 每日签到 code=1 → 11800 `t2o3tal_day 0→1`。
- PASS 11804 八日签到 code=1 → 11803 领取列表含 day=1。
- PASS 23132 每日免费礼包 code=1 → 23131 `b2u3y_times 0→1`。
- PASS 23455 单抽 code=1 → 23454 `t2o3day_times 0→1`。
- PASS 18104 进入第 1 层 code=1 → 18101 layer=1。
- FAIL ×3：奖励/扣减在 core 背包/货币中不可见见 §4.1。

### C6 上报类 / C7 支付
- PASS C6（宿主层）：`createShim` 下 `bl.reportScene({sceneId:7})` success 回调 `{errMsg:"reportScene:ok"}` 且记录 1 条；`SQSDK.dataReport` 回调 `{state:0,code:0,msg:"ok",data:{}}`。**未调用系统协议外的任何网络**。说明：systems 四组的 C→S 协议里没有独立的“上报”语义 id（coverage 里无对应 handler）；上报类由 host shim 承担，本项用 shim 独立复核。
- PASS C7：11117/11122 返回 `c2o3de=0` + “本地私服：充值/支付已禁用”；21100 返回 code=1；总耗时 110ms，不卡死。

### B4 全量已注册 id sweep（重启后，LE 客户端）
- PASS 168/168 收到合法回包（sweep 4.8s）；同 id 响应 168；decodeErrors=0；client unknownIds=0；handler/fatal 日志 0。
- 每个 id 用 c1tos2 schema 构造最小 payload（string "t"、整数 1、int64 `0~1`、数组 []）；回包按 s1toc2 严格解码（无尾随字节、帧长一致，extraBytes=0）。
- 72 个回包 `m2s3g/msg` 为空属于正常（读接口无 message 字段），不是失败。

### B5 未注册 / 坏帧 / 心跳
- PASS 未注册但有 s1toc2 的 18310（stub）收到默认回包（`{"list":[]}`，codecLen=2，严格解码）。
- PASS 未注册且无 s1toc2 的 11603 无回包、不崩。
- PASS 发送 3 字节短帧、40 字节 0x5a 垃圾、文本帧、协议表外 id 9999 帧后：服务存活、无 handler/fatal 日志、**随后 10002 心跳正常返回**。

### A10 持久化（15:23 实际结果）
- PASS 重启后 10000 `p2l3ayer_list` 仍含角色（uid `verify2-1797751427085`，pid `0~100001`）。
- PASS 英雄等级 2→2；道具 30110101 数量 2→2；g2o3ld 1220→1220；公会 id/名 `V2公会428496/0~1` 不变；签到 total_day 1→1。
- 说明：早期脚本曾用 20110101 做 A10 基线（因影子库存恒为 0，无区分度），已改为用 30110101 宝箱计数；C2 使用宝箱后又获随机奖励，该计数在基线为 2，属正常随机发奖。

## 4. 代码审查问题

### 4.1 【高】economy 影子库存：签到/商店/抽卡奖励与扣费对 core 背包/货币不可见（3 个 FAIL 的根因）

证据（端到端）：
- 11801 领取 `s4i5gn_cfg` day1 奖励 `{20110101,100}` 返回 code=1，但 **11312 查询 20110101 = 0**（11301 也查不到）。
- 23132 领取每日礼包 1001（奖励 `{1,20},{20210100,1}`）返回 code=1，但 **11101 g2o3ld 1220→1220**，且 11312 查 20210100 = 0。
- 23455 单抽消耗 20210600 并返回 code=1，但 **11312 查 20210600 0→0**（economy 内部初始有 100 张，客户端背包从未显示）。

代码位置：
- `private-server/src/systems/economy/state.js:10-29` `INITIAL_ITEMS`（含 `"1": 5000000` 星钻、`20210600:100` 等）；`:86 addItem`、`:103 canAfford`、`:116 payCosts`、`:128 grantItems` 全部只读写 `econ.items`；`:175` `items: { ...INITIAL_ITEMS }`。
- `private-server/src/systems/economy/{sign,shops,wish,mj,battlepass}.js` 全部通过 `getEconomy`/`grantItems`/`payCosts` 操作该影子库存（如 `economy/shops.js:70-85`、`economy/wish.js:184`、`economy/sign.js:87`）。
- core 的 `private-server/src/systems/core/state.js:80 START_BAG`、`:185 newBag()`、`:497 addBagItem`、`:577 grantRewards`，与 `player.js` 的 `11101 g2o3ld` 全部只操作 `player.state.core.bag/currency`。
- `grep -rn "state\.core\|addBagItem\|addCurrency" private-server/src/systems/economy/` 结果为空，两个库存之间没有任何同步。

影响：客户端从 11301/11312/11101 读不到签到、商店、抽卡奖励；消费抽卡券时背包数量也不变；抽卡英雄只写入 `econ.items`/`wish.results`，core 12000 英雄列表不变。economy 单组测试（只检查 econ 自身）和 core 单组测试（只检查 core 自身）都能通过，但 `registerAll` 集成后矛盾暴露。按 C2/C5 判定为 FAIL（严重度：高）。

建议（未改代码）：让 economy 的 grant/pay 走 core 的 bag/currency（共享同一 inventory），或明确另设协议暴露影子库存并在客户端文档化；二者取其一后再跑本审计。

### 4.2 【中】11804 重复注册，core 的实现被 economy 覆盖

- `private-server/src/systems/core/sign.js:35`：`{ id: 11804, ..., status: "partial", path: "systems/core/sign.js", note: "...奖励真实入货币/背包..." }`
- `private-server/src/systems/economy/sign.js:156`：`reg(11804, ...)`，`status: "implemented"`，写入 `econ.eight`。
- `systems/index.js` 注册顺序 core → battle → social → economy，dispatch.register 后写覆盖前写；coverage-live 中 11804 的 path 为 `systems/economy/sign.js`，`core.sign8` 这条路径实际不可达。
- 后果：core 自带测试（单独注册 core）通过核心的 `sign8` 路径；economy 测试（单独注册 economy）通过 `econ.eight` 路径；集成后以 economy 为准，两条状态字段只存活一条，容易误判“两边都实现”。
- 建议：由 lead 明确 11804 归属，删除另一处注册（或 core-index 排除本 id），并统一状态字段。未改代码。

### 4.3 【低~中】`implemented` 但实为固定回包/半占位的 handler（诚实标注问题）

（11804 之外，无 ws-auth/越界 id。）

| id | 文件:行 | 现状 | 建议 |
|---|---|---|---|
| 21100 | `economy/charge.js:45` | `async () => ({c2o3de:1,m2s3g:"ok"})` 固定成功，无订单/状态 | 标 stub（或注明订单查询占位） |
| 18126 | `economy/mj.js:726-732` | 恒返回 `{members:[]}` | 标 stub/partial，或接公会成员数据 |
| 15342 | `social/index.js:1411-1418` | 恒返回 `{e2x3pire_time:0,l2e3ave_times:0}` | 标 stub/partial |
| 15325 | `social/index.js:1212-1235` | 收藏捐献计数/日志/周贡献持久化，但**未扣道具、未发奖励** | 标 partial 或补扣费/发奖 |
| 15324 | `social/index.js:1171` 附近 | 捐献信息读，奖励物品列表恒为空 | 标 partial |
| 18127 | `economy/mj.js:734-748` | “本地充值补充体力”直接加体力/充值点，不接支付；code=1 | 离线可接受，但建议明示“本地免费补体力”或标 stub |
| 18111 / 18125 / 18134 | `economy/mj.js` 对应 reg | 排行榜只含当前角色/本地公会（单机现实） | 已注明“本地”；如严格按“真实多人排行”验收应标 partial |

对照：16806 / 15904 / 23690 / 13000–13006 / 11704 等已诚实标 `partial` 或注明空数据；上述 `implemented` 标注与契约 §0.7/§2.6 “固定回包标 stub”不完全一致。

### 4.4 【低】读接口初始化 economy 子状态后不立即落盘（小问题）

- `economy/wish.js:130-136` 23454 只在 `getEconomy` 返回 `dirty` 时 savePlayer，`getActState()` 创建的 `wish.byAct[activityId]`/`selectId` 不落盘；`economy/sign.js` 23472（活动签到主信息）创建 `activitySign.byAct` 后也没有 savePlayer。
- 影响：只读后被强杀，初始化字段丢失（下次读会重建，不会丢已写入的领取记录），属于低风险写放大/持久化时机问题。

### 4.5 【提示】覆盖矩阵文件过期

- `integration/coverage-matrix/coverage-matrix.json` 生成时间 `2026-12-20T06:59:39Z`，其中 `registration.handlerCount=0`、全表 stub 1495（`evidence-b2-check.txt` 也是 registeredHandlers=0 的旧 PASS）。
- 当前实际注册 168；必须由 protocol-coverage/协调者重跑 `coverage-matrix/generate.mjs`（和 `check-consistency.mjs`），否则 B1/B2 用旧矩阵会得到与现状不符的结论。该目录不在我的写入范围，未改。

### 4.6 【提示】端到端期间实现从“大端”切成“小端”，契约注释仍旧

- 15:21:29 左右 `private-server/src/codec/index.js` 被改为小端（真实客户端 `CCByte.$curEndian=true`），帧头也改为 LE；本审计改用 LE 客户端后握手/回包全部正常。最终结果以 LE 为准。
- 遗留文字不一致：`codec/index.js` 顶部注释第 13-14 行仍写帧头 `BE`（实际 `setUint32(..., true)` LE）；`integration/SWARM-CONTRACT.md §0.4` 仍写“全部大端”。请协调者同步文档，避免下一位 verifier 用错字节序。

## 5. 未决

1. 影子库存（§4.1）是否修：需要 lead 决策共享仓库还是改为协议暴露；修复后请重跑 `audit.mjs`（当前 3 FAIL 应转 PASS）。
2. 11804 归属（§4.2）与 §4.3 的 `implemented` 标注：需要各 worker/lead 处理；本次未改实现。
3. `integration/coverage-matrix/**` 重生成；目前是旧矩阵。
4. 契约/代码注释的端序同步（§4.6）。
5. 其余业务 read 接口对任意最小 payload 均能合法回包；但“某些业务参数校验失败”在本次 sweep 中属于预期的 `c2o3de=0` 类回包，不计协议失败。未验证真实客户端 UI 交互（不在本 verifier-2 范围；A8/A9 由 host/base verifier 覆盖）。

## 6. 改动路径

仅新增/写入本目录：

- `integration/verify-swarm/systems/audit.mjs`
- `integration/verify-swarm/systems/code-review.mjs`
- `integration/verify-swarm/systems/lib/codec.mjs`
- `integration/verify-swarm/systems/lib/client.mjs`
- `integration/verify-swarm/systems/REPORT.md`
- `integration/verify-swarm/systems/coverage-live.json`
- `integration/verify-swarm/systems/coverage-current.json`（早期快照，已被 live 取代）
- `integration/verify-swarm/systems/registry-audit.json`
- `integration/verify-swarm/systems/out/**`
- `integration/verify-swarm/systems/logs/**`
- `integration/verify-swarm/systems/tmp-data/**`（存档证据）

---

## 2026-12-20 15:45 协调者收尾复跑（问题已修复）

- 高：经济组与核心组背包/货币已统一。`economy/state.js` 通过 `makeEconomyApi` 注入 config，`getEconomy` 挂接 `ensureCore` 的 `state.core`（非枚举 `__core`）；`itemCount/addItem/payCosts/grantItems` 全部读写 `state.core.currency` / `state.core.bag`，旧 `economy.items` 首次桥接时一次性迁移。`economy.test.mjs` 的断言辅助已改为读 core 背包/货币。
- 中：删除 core 对 11804 的重复注册（保留 economy 实现），core 注册数 39，`core.test.mjs` 同步。
- 低：`21100/18126/18127/15324/15325/15342` 已如实降级为 `partial`（固定/半占位回包）。覆盖矩阵重生成。
- 复跑 `node integration/verify-swarm/systems/audit.mjs --http-port 18488 --ws-port 19401` → **total=70 pass=70 fail=0**；`private-server && node --test` → 94 pass / 0 fail / 1 skipped。
- 覆盖矩阵最终值：implemented 151 / partial 23 / stub 1321 / unhandled 7（implemented 含 6 个 ws-auth 特判）；B2 PASS。
