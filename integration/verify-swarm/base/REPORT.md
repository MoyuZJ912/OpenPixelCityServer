# 指尖像素城私服 · verifier-1 独立复核报告

复核范围：codec / ws-auth / http / config / storage / 通用 dispatch
复核时间：2026-12-20 15:17–15:20 (Asia/Shanghai)，最终汇总 `2026-12-20T07:17:44.081Z`
工作目录：`<server-root>`
运行环境：Node v24.22.3（ESM）
写入范围：只写 `integration/verify-swarm/base/**`；**未修改任何实现、测试或其它目录文件**。

## 0. 结论速览

| 项目 | 结论 | 说明 |
|---|---|---|
| SWARM-CONTRACT §0.3 帧结构修订 | **PASS（确认）** | C→S 含 seq、S→C 无内层 id、首包 10006 用 key=1、encodeByKey 语义、int64 低字在前，全部与真实源码一致 |
| 字段整数字节序（§0.4 / CONTRACTS §1） | **FAIL** | 真实客户端 **小端**；实现与测试按 **大端**，所有多字节字段反向 |
| A5–A7（真实客户端语义，小端独立客户端） | **FAIL** | 首包 10006 被真实客户端读成 totalLen=67108864，永远等后续字节；不会发 10002/10000 |
| A5–A7（按服务端当前大端假设 + §0.3 结构） | **PASS** | 10006→10002→10000→10004→11716→10005→10003 全链路通过，200/200 批量协议严格解码 |
| HTTP | **PASS** | ver.json 逐字节、197/197 config、remote 抽样、签名、CORS、错误码、路径穿越全部通过 |
| config | **PASS** | 197/197 独立解密；7 个更新表与 bcpzdir 旧副本确实不同，加载源全部 server_root |
| storage | **PASS** | 每写落盘、重启恢复、8 角色上限、损坏恢复、原型污染检查 |
| 明显安全/崩溃缺陷 | **PASS（未发现）** | 路径穿越、超大 body、原型污染、坏帧均被安全处理；仅 INFO 级默认监听 0.0.0.0 |
| `integration/verify-dsh/ws_client.mjs` 与真实客户端兼容 | **不兼容** | 帧结构、首包 key、内层 id、XOR 尾段、端序五项均不符；实测对本服务也 FAILED 4/4 |
| **总体** | **FAIL** | P0：真实客户端无法与本实现完成 WebSocket 握手；HTTP/config/storage 正常 |

> 一句话：**§0.3 的帧结构修订是对的，但“全部大端”这个从 CONTRACTS 继承下来的结论是错的。真实客户端从 `cc.1f122.js` 的 `CCByte` 到所有 DataView 调用都是小端。** 服务端与所有现有测试/验收客户端都自洽地用了大端，所以自测全绿，但和真实客户端不互通。

---

## 1. 源码推导（独立复核，不照抄实现者测试）

### 1.1 关键源码位置

`指尖像素城/app/cocos-js/cc.1f122.js` 是单行压缩文件（全文件 line 1），以下给出 **字节偏移（offset）** 与原文片段；`指尖像素城/app/src/bundle-scripts/main/index.71f58.js` 有 3946 行，给出真实行号。

| 事实 | 源码位置 | 原文（节选） |
|---|---|---|
| CCByte 默认端序标记 = true，并直接传给 DataView | cc.1f122.js offset 1470514（line 1） | `this.$curEndian=!0` |
| setUInt 把 `$curEndian` 当 `littleEndian` 参数传入 | offset 1474198 | `this.$useView.setUint32(this.$wpos,t,this.$curEndian)` |
| getDeUInt：临时 XOR 4 字节 → 读 → 还原 | offset 1472561 | `this.decryptByte(t,4),e=this.$useView.getUint32(this.$rpos,this.$curEndian),this.decryptByte(t,4)` |
| getDeUShort 同理 | offset ~1472835 | `this.decryptByte(t,2),e=this.$useView.getUint16(this.$rpos,this.$curEndian),this.decryptByte(t,2)` |
| string：u16 长度（同端序）+ UTF-8 | setUTF offset 1474424 | `this.$useView.setUint16(this.$wpos,n,this.$curEndian)` |
| encodeByKey：先 XOR 前 front 字节；再 XOR 剩余部分末尾 back 字节 | offset 1476835 | `if(e>0){c=e,r<e&&(c=r);for(...)} if(n>0){var h=r-c;h>0&&(h>n&&(h=n));for(...)}` |
| int64 读：`EH({lByte:getUInt(), hByte:getInt()})` → `"h~l"` | decompress offset 1494018；EH offset 1465870 | `function EH(t){return t.hByte.toString()+"~"+t.lByte.toString()}` |
| int64 写：`CH(str)` 后 `setUInt(lByte)`、`setInt(hByte)` | compress offset 1494680；CH offset 1465934 | `n.setUInt(s.lByte),n.setInt(s.hByte)`；`CH` 对无 `~` 输入返回 `{lByte:0,hByte:0}` |
| C→S outDatas：`totalLen=codecLen+3`，`setUInt(totalLen)`,`setUShort(id)`,`setByte(useIdx)`,`setBytes(codec)` | offset 1491915 | `var c=s.wtLen+3,l=c+4,... u.setUInt(c),u.setUShort(t),u.setByte(n),u.setBytes(s),u.encodeByKey(this.$useKey,32,32)` |
| C→S seq 取自 `$useIdx`，发送后 `>=127→0` 否则 +1 | 同上 | `n>=127?n=0:n++;this.$useIdx=n` |
| GNetWork 构造器：`$useIdx=-3,$useKey=1` | offset ~1489600 | `this.$useIdx=-3,this.$useKey=1` |
| inServer：连接时把 `$useKey` 重置为 1 | inServer offset 1491112；`$useKey=1` offset 1490144 | `this.$useKey=1` |
| S→C checkDatas：读 `totalLen=getDeUInt(key)`、`id=getDeUShort(key)`、`n=totalLen-2`，取 n 字节后 `encodeByKey(key,26,32)`，**没有读内层 id** | offset 1493227 | `var e=this.$useKey,n=t.getDeUInt(e);...var i,r=t.getDeUShort(e);(n-=2)<0&&(n=0);...t.getBytes(c,0,n),c.encodeByKey(e,26,32)` |
| 客户端收 10006 后 `setUseParam(s2e3q,k2e3y)` 并立即发 10002 | index.71f58.js **line 3475** | `K.bc1p10006r=function(c){this.netMgr.setUseParam(c.s2e3q,c.k2e3y),...this.bc1ToSer(10002);...}` |
| 10000 组包：服务器 pf/sid、uid、token、版本、j2s3on、cookie、timestamp | index.71f58.js line 3475 | `_.t2i3mestamp=Date.now(),this.bc1ToSer(1e4,_)` |

> **端序结论**：JS 的 `DataView.get/setUintX(offset, littleEndian)` 中 `true` 就是 **little-endian**；这里 `$curEndian=!0` 初始为 true，且全文件没有任何把它改回 false 的赋值/调用。因此**真实客户端所有 16/32 位整数、string 长度前缀、int64 的两个 32 位字、帧头 totalLen/id 都是小端**。CONTRACTS.md:11 写的“DataView 默认大端（`$curEndian=true`）”把 DataView 的参数语义搞反了。

### 1.2 逐条判定 SWARM-CONTRACT §0.3

| §0.3 条目 | 判定 | 说明 |
|---|---|---|
| encodeByKey(key,front,back)：前 min(front,len) 字节 XOR；再对剩余部分末尾 min(back,len-front) XOR；len<=front+back 时每字节只 XOR 一次 | **确认** | 与 offset 1476835 的 loop 完全一致；旧 `frame_sim.mjs:25-26` 的“整帧末 32”在 32<len<64 时不同（重叠字节被异或两次），是错的 |
| C→S：`[totalLen=3+codecLen][id][seq][codec]`，整帧 XOR(32,32)；seq 来自 `$useIdx`，初值 39，>=127 归 0；-3 不发 | **确认** | outDatas 原文；seq 字节确实存在。旧 CONTRACTS.md:22 的“无 seq、totalLen=2+len”错误 |
| S→C：`[totalLen=2+codecLen][id][codec]`，无内层 id；客户端读头时临时 XOR，payload 再做 encodeByKey(key,26,32) | **确认** | checkDatas 原文；旧 CONTRACTS.md:28 的“payload 最前面再写一遍 id”错误 |
| 首包 10006 用 key=1；客户端拿到 s2e3q=39/k2e3y=22 后切 key=22、seq=39 | **确认** | inServer 设 `$useKey=1`；客户端 `setUseParam` 使用服务端下发的两个 uint8。服务端下发 39/22 时正好等于 id 0x2716 的高低字节 |
| int64：低 32 位在前（uint32）、高 32 位在后（int32）；发给客户端必须是 `"h~l"` 字符串；CH 对 number 得 0~0 | **确认**（顺序/字符串格式） | 但字节序同样是**小端**（写入端 `$curEndian=true`），实现用大端写两个 32 位字 |
| §0.4 “全部**大端**” | **否决** | 真实客户端为小端；实现 codec 全用 `false`（大端），根因即此 |

### 1.3 端序实证（可复现）

服务端当前（大端）发出的 10006 首包（本题最终抓包）：

```
hex: 01 01 01 05 26 17 26 17    (8 bytes, key=1)
明文: 00 00 00 04 27 16 27 16  (totalLen BE=4, id BE=10006, codec [39,22])
```

真实客户端用小端 `getDeUInt(1)` 读取前 4 字节：

```
XOR key1 后: 00 00 00 04  → 小端读 = 0x04000000 = 67108864
0x04000000 > 剩余字节数  → checkDatas 把 rdpos 置 0，等待更多数据
=> 永远不会触发 bc1p10006r，不会 setUseParam、不会发 10002/10000
```

同样内容按真实客户端小端应发送/接收的 10006 首包应为：

```
05 01 01 01 17 26 26 17
(LE totalLen=4: 04 00 00 00; LE id=10006: 16 27; codec 27 16; 整帧 XOR 1)
```

C→S 10002 心跳的对照（seq=39，key=22）：

```
真实客户端(LE): 明文 03 00 00 00 12 27 27 → 线上 15 16 16 16 04 31 31
服务端假设(BE): 明文 00 00 00 03 27 12 27 → 线上 16 16 16 15 31 04 31
```

我用真实客户端语义发送 LE 心跳（`15 16 16 16 04 31 31`），服务端按大端读成 totalLen=0x03000000，直接丢弃（无回包）；见 `out/final-ws-le.json`。

> 影响面：这不只是帧头。**就算只把 totalLen/id 改成小端，10000/10004/10005/11716 等所有多字节字段（int32/uint32、string 的 u16 长度、int64 的两个 32 位字）仍会错位。** 修复必须覆盖 `Writer`/`Reader` 的全部 `false` 与帧头读写。

---

## 2. 独立测试脚本与运行方式

所有脚本在 `integration/verify-swarm/base/`，**客户端编解码不 import private-server 的 codec**（`lib/codec.mjs` 从 `cc.1f122.js` 独立实现，支持 `le=true` 真实客户端与 `le=false` 对照组）：

| 文件 | 作用 |
|---|---|
| `lib/codec.mjs` | 独立字段/帧编解码；小端源语义 + 大端对照；XOR、int64、数组、严格解码 |
| `lib/xk-client.mjs` | 独立 WS 客户端，复刻 GNetWork：首包 key=1、收 10006 切 param、自动 10002、seq、-3 不发、缓冲区累积 |
| `test-codec.mjs` | 源码事实/端序/XOR/字段/帧自测（25 项） |
| `test-ws.mjs` | `--mode le` 真实客户端兼容性；`--mode be` 契约格式 A5–A7、批量协议、坏帧、角色上限、重启验证 |
| `test-http.mjs` | 静态/业务 HTTP/CORS/错误/路径穿越（38 项） |
| `test-config.mjs` | 独立解密 197+与 bcpzdir 对比 7 表（12 项） |
| `test-storage.mjs` | 直接导入实现 storage 做白盒（29 项，只读实现） |
| `run-all.mjs` | 一键：起服务(18388/19301, 临时 data) → 全部测试 → 重启 → 持久化；对预期 FAIL 的 LE / 旧客户端步骤单独标记 |

最终一键命令与真实输出摘要：

```bash
cd <server-root>/integration/verify-swarm/base
node run-all.mjs
```

```
[OK] test-codec.mjs  status=0 expect=pass
[OK] test-config.mjs --out status=0 expect=pass
[OK] test-storage.mjs --out status=0 expect=pass
[OK] server final-1 ready {"ok":true,"http":18388,"wsPort":19301}
[OK] test-http.mjs --http --ws --out status=0 expect=pass
[OK] test-ws.mjs --mode --port --http --out status=1 expect=fail      # 真实客户端 LE，见 P0
[OK] test-ws.mjs --mode --phase --port --http --uid --state-file --batch --out status=0 expect=pass
[OK] test-ws.mjs --mode --phase --port --http --uid --state-file --out status=0 expect=pass
[OK] server final-2 ready {"ok":true,"http":18388,"wsPort":19301}
[OK] test-ws.mjs --mode --phase --port --http --state-file --out status=0 expect=pass
[OK] test-ws.mjs --mode --phase --port --http --state-file --out status=0 expect=pass
[OK] verify-dsh/ws_client.mjs (对当前服务端) status=1 expect=fail
[OK] verify-dsh/frame_sim.mjs 自检 status=0 expect=pass

===== SUMMARY =====
registeredHandlersAtBoot: {"boot1":"168","boot2":"168"}
codec            25/25 pass, 0 fail
config           12/12 pass, 0 fail
storage          29/29 pass, 0 fail
http             38/38 pass, 0 fail
wsLe             4/7 pass, 3 fail      # 真实客户端 LE 预期失败
wsMain           16/16 pass, 0 fail
wsLimit          16/16 pass, 0 fail
wsRestartMain    8/8 pass, 0 fail
wsRestartLimit   9/9 pass, 0 fail
LE real-client test: 3 failures (expected: P0 endianness)
ws_client compat step status: 1
```

最终服务启动命令（等价于 run-all 内部）：

```bash
cd <server-root>/private-server
node src/main.js --http-port 18388 --ws-port 19301 --data-dir <临时目录>
```

> 快照说明：最终两次启动均为 **registered handlers=168**（系统 worker 最终快照）；此前 15:16 的一次运行中曾观察到 129→174 的注册表变化，说明当时 systems 仍在写，之后已稳定。以下“最终链路”结果均基于 168 handler 的最终快照。

---

## 3. A5–A7 与 WS 复核

### 3.1 真实客户端（小端）兼容性：**FAIL**

命令：`node test-ws.mjs --mode le --port 19301 --http 18388`

真实输出（`out/final-ws-le.json`）：

```
PASS WS 建连成功（/xkminirelease_1 路径）
PASS 服务端立即下发首包 len=8 hex=0101010526172617
FAIL 真实客户端(小端)把首包 totalLen 读成 4  实际 totalLen=67108864 (0x4000000)
FAIL 真实客户端(小端)解出 10006 的 s2e3q=39,k2e3y=22  handshakeSeen=null
PASS 真实客户端自动发包前 useIdx=-3（10006 未解出 -> 不发送任何 C→S）
FAIL 补充: 小端 C→S 10002 心跳被服务端解析并回包  sent=15161616043131 replies=[]
PASS 补充: 服务端未因小端帧崩溃（/health 正常）
FAILED 4/7
```

结论：**真实客户端在 A5 首包 10006 处就卡住**，A5–A7 无法完成。服务端本身没崩。

### 3.2 按服务端“大端 + §0.3 结构”的对照客户端：**PASS（仅自洽证明）**

命令（最终快照）：

```bash
node test-ws.mjs --mode be --phase main --port 19301 --http 18388 \
  --uid vfy-final-main --state-file tmp-data-final/final-main.json --batch 200
```

真实结果（16/16 PASS）：

- A5：首包 10006（key=1）解出 `{s2e3q:39,k2e3y:22}`，客户端切到 key=22、useIdx=39
- A6：10002 心跳回包 `t2i3me>0`（例：`1797750990`）
- A6：10000 登录新账号：`c2o3de=1`、`c2l3ient_ver="1.3.1046000003"` 回声、`a2c3count` 一致、`p2l3ayer_list: []`
- A6：10004 建角：`c2o3de=1`、`p2l3ayer_id:"0~100001"`、`n2a3me:"verify-vfy-final-main"`、`s2e3x:1`、`l2e3vel:1`
- A6：11716 改名：`c2o3de=1`、`n2a3me:"Verifier1"`、`s2e3x:1`
- A7：10005 进角：`c2o3de=1`；服务端随后主动推送 10003 `{t2i3me,o2p3en_time}`（均为服务器秒）
- 批量：按 c1tos2 schema 构造并发送 **200 个**协议；收到 **200/200** 回包，全部按 s1toc2 **严格解码**成功（无多余/缺失字节、无 decodeErrors、无串包 id）
- 坏帧：<6 字节、随机 40 字节、未注册 id 65000 带 payload、截断的 10000、C→S 误发 10006、重复 seq=200、LE 帧、文本消息 → 服务端不崩，随后 10002 心跳正常，`/health` 正常
- 最终服务日志中 batch 200 期间 `[dispatch] handler error` 数量 = 0

最终抓包样例（`out/final-ws-main.json` 的 evidence.rawFrames，服务端“BE 契约格式”）：

```
S→C 首包 10006: 01 01 01 05 26 17 26 17          (len 8, key=1)
S→C 10002 回包: 16 16 16 10 31 04 7d 31 96 d8     (len 10, key=22)
    XOR 0x16 => 00 00 00 06 27 12 6b 27 80 ce
    totalLen=6, id=10002(BE), t2i3me=0x6b2780ce=1797750990
C→S 10002(seq=39): 16 16 16 15 31 04 31          (len 7)
    XOR 0x16 => 00 00 00 03 27 12 27  (totalLen=3, id=10002, seq=39)
C→S 10000(seq=40): 16 16 17 4f 31 06 3e ...      (len 349, 首字节段见 out)
C→S 10004(seq=41): 16 16 16 15 31 02 3f          (len 7)
C→S 11716(seq=42): 16 16 16 19 3b d2 3c 16 1f 40 73 64 7f 70 7f 73 64 27 17 (len 19)
C→S 10005(seq=43): 16 16 16 1d 31 03 3d 16 17 90 b7 16 16 16 16 (len 15)
```

> 注意：这些 C→S 帧是**大端**的，所以是“当前实现的契约格式”，**不是真实客户端会发出的格式**；真实客户端对应的前 4 字节应为 LE 顺序。

### 3.3 角色上限与重启持久化（按服务端契约格式）

- `--phase limit`：同一账号连续 10004 建角，前 8 个成功（id 100018–100025），第 9 个被拒：`{"c2o3de":0,"m2s3g":"创建角色失败",...}`；16/16 PASS。存储层 `PLAYER_LIMIT=8`。
- 重启后再登录：
  - main 账号 `vfy-final-main`：角色列表仍有 1 个 `{p2l3ayer_id:"0~100001",n2a3me:"Verifier1",s2e3x:1,l2e3vel:1}`（8/8 PASS）
  - limit 账号 `vfy-final-limit`：8 个角色全部保留，重启后第 9 个仍被拒绝（9/9 PASS）
- 最终 data 目录 `store.json` 重启前后 accounts=3、players=9 一致。

---

## 4. HTTP 复核（38/38 PASS）

命令：`node test-http.mjs --http 18388 --ws 19301 --out out/final-http.json`

- `GET /formal/bilibili/ver.json`：200，42 字节，与 `server_root/ver.json` **逐字节一致**，sha256 `7d08924d905054b086a81cc9b2d791bb54df9eddb2cd61790a4833d06ed0ef6c`；JSON 内容 `chkVer=""`、`lgpri=1`、`tasteVer=""`（未误改成 1.3.46）
- **197/197** 个 `config/*.bin`：全部 200、逐字节一致、Content-Type `application/octet-stream`
- remote 抽样 13 个文件（png/jpg/mp3/astc/atlas/ttf/json/bin/webp + 5 个 bundle config.json）：全部 200、逐字节一致、MIME 正确
- `xkbilibilicode.jpg`（394523 B）与 `xkclubimg.png`（8589 B）逐字节一致、MIME 正确
- `POST /serversV15`（正确签名 + `?<ms>`）返回：
  ```json
  {"pld":[],"wss":false,"wh":0,"ms":{},"ds":[{"pf":"1023513_823","sid":1,"sn":"本地服","h":"127.0.0.1","port":19301,"state":0,"isWss":false,"ot":0}]}
  ```
  `wss=false`、`wh=0`、`state=0`、`h=127.0.0.1`、`port=WS`、`isWss=false` 全部符合要求；`bc1fgetSerTag` 变体（带 ms_id/p/pf/tdchannel）同签名通过
- 签名错误/缺字段 → 400 `{"error":"bad sign"}`；GET `/serversV15` → 405
- `POST /notices` 有效签名 → 200 `{"data":[]}`；错签名 → 400
- `GET /ip/addr` 有效签名 → 200 `{data:{city_name:"Local",region_name:"Local",country_name:"CN"}}`；错/缺参数 → 400
- 错误签名与错误请求：非法 JSON → 400；顶层数组 → 400；>64KiB body（Content-Length 与 chunked 两种）→ 413
- 路径穿越测试 **10/10** 被拒（400/404，无文件泄漏）：`..%2f`、`%2e%2e%2f`、`%5c` 反斜杠、`%00`、`/xk/../..`、`/formal/.../../../server_root/ver.json`、`..%252f` 等；畸形 `%ZZ` → 400
- OPTIONS `/serversV15` → 204；`Access-Control-Allow-Origin: *`、Methods 含 GET/POST/OPTIONS、Headers 含 Content-Type；普通 GET 也带 ACAO
- HEAD `/formal/bilibili/ver.json` → 200、空 body、Content-Length 42
- `/health` → `{"ok":true,"http":18388,"wsPort":19301}`；`/` → 200 服务说明；`/xk/game.json` 与 `app/game.json` 逐字节一致；未知路径 404；POST `/health` 405

源码复核：`http/handler.js` 的 `parseRequestUrl`（92-115）先对路径解码、拒绝 NUL/反斜杠/`..` 段，再 `safeJoin`（118-123）用 `path.resolve` 并校验前缀；`readJsonBody`（182-242）在 Content-Length 与流式累计两处限制 64KiB；`applyCors` 统一加头。HTTP 路径未发现可绕过点。

---

## 5. config 复核（12/12 PASS）

命令：`node test-config.mjs --out out/final-config.json`

- 独立按 `getUTF8OfKey(4648)` 解密：头 4 字节 LE、每字节 `^40`；正文 `[40,18]` 循环 XOR；**197/197** 均为合法 JSON（顶层 object/array）
- 独立从 `remote/bcpzdir` bundle（`config.00a64.json` 的 paths/uuids/versions.native，自写 Cocos 压缩 UUID 还原）解析旧副本：197 张表全部能定位并解密，与 server_root 全量对比
- **恰好 7 个不同**，与已知清单一致：
  `a4c5tivity_gift_cfg`、`c4h5arge_cfg`、`g4e5ar_cfg`、`g4i5ft_cfg`、`yy_gold_stone_cfg`、`yy_hero_token_new_cfg`、`yy_wish_recruit_cfg`
- 实现 `loadConfigs`：`names().length=197`，所有表 `source(name)==="server_root"`，`differences()` 等于上表 7 个，`get("x.bin")`/`has` 行为正确，197 张表逐表与独立解密一致
- `_meta/server-root-plan.json` 配置计划名单 197 条，包含 7 个更新表

---

## 6. storage 复核（29/29 PASS + 端到端重启）

命令：`node test-storage.mjs --out out/final-storage.json`

- 空库 stats、store.json 创建；`getOrCreateAccount` token 稳定 `local-token-<uid>`；meta 落盘
- `createPlayer`：id uint32 从 100001 起、`level=1,exp=0,openTime 秒,state={}`；每次写后 store.json 立即包含；无残留 `.tmp`
- 可建到 8 个；第 9 个抛 `PLAYER_LIMIT`；失败后仍 8 个
- `savePlayer` 保存嵌套 state，重启（新实例）后保留；token/角色/state/name/openTime 都在
- `nextId("player")` 重开后不重复；`nextId("guild")` 独立计数从 1；`nextId("__proto__")` 拒绝；`getPlayer("h~l")` 可解析
- 角色迁移账号列表一致性、`deletePlayer` 正常
- 损坏 `store.json`：不抛异常，备份 `.bak` 并重置空库
- `savePlayer` 带 `__proto__` 不污染 `Object.prototype`；`getOrCreateAccount("__proto__")` 作为 Map key 安全
- `maxPlayers` 选项生效（上限 2）
- 端到端（经 WS，见 §3.3）：重启后角色/角色上限均保持

---

## 7. 明显安全/崩溃问题检查结果

未发现可被外部触发的明显安全/崩溃缺陷（仅目录内测试数据操作）：

- HTTP 路径穿越/编码绕过：10/10 拒绝（见 §4）；无目录列表
- 超大 body：65KB/70KB Content-Length 与 chunked 均 413
- HTTP JSON：非对象/非法 JSON 400；`verifySignedBody` 只取固定标量字段，无对象原型合并
- WS：任意垃圾帧、畸形长度、未注册 id、截断 payload、重复 seq、文本帧、LE 帧均不崩；坏帧后心跳与 /health 正常；异常都被 gateway 捕获并计数
- storage：Map 存 uid/playerId，`__proto__`/`constructor` 作为 uid 或 nextId kind 不会污染；原子写 tmp+fsync+rename；损坏 JSON 备份后重置
- INFO（非缺陷）：`main.js:28` 默认 `host=0.0.0.0`，HTTP 无鉴权且 CORS 为 `*`。作为本机/局域网测试服可接受；若只允许本机访问可显式 `--host 127.0.0.1`

---

## 8. `integration/verify-dsh/ws_client.mjs` 兼容性结论

**结论：不兼容真实客户端，且与当前服务端也不兼容。**

源码对比（全部为旧 CONTRACTS 描述，已被真实源码否决）：

| 缺陷 | ws_client.mjs 位置 | 真实客户端（cc.1f122.js） |
|---|---|---|
| 首包读取键固定 key=22（`KEY=USE_KEY`） | line 9、91-107 | 首包 10006 必须用当前 key=1 |
| C→S 帧无 seq，`totalLen=2+len`，帧长 `6+codec` | 82-90 | 有 seq，`totalLen=3+len`，帧长 `7+codec` |
| C→S 尾段 XOR 用“整帧末 32” | 87-88（两个循环） | 剩余部分（len-front）末尾 32；len<64 时行为不同 |
| S→C 期望内层前缀 id，多解 2 字节 | 104-106 | 无内层 id；`n=totalLen-2` 直接是 codec |
| 全部整数大端 | Buf 13-20（DataView 默认） | 小端 |

验证：

1. 对当前服务端运行：
   ```
   cd <server-root>
   node integration/verify-dsh/ws_client.mjs --port 19301 --uid vfy-final-wsclient
   ```
   实际输出（`out/final-wsclient-run.log`）：
   ```
      S2C
   FAIL A5: 首包 10006 解出 {s2e3q:39,k2e3y:22} null
   FAIL A6a: 10002 心跳回包 t2i3me>0 null
   FAIL A6b: 10000 登录成功 c2o3de=1 且 c2l3ient_ver 回声 null
   FAIL A6c: 10004 创建角色 c2o3de=1 且 p2l3ayer_id 合法 null
   FAILED 4/4
   ```
2. `integration/verify-dsh/frame_sim.mjs` 自检输出 `ALL_OK`（L=0..100 全 true），但它的 `buildSC/parseSC` 只是在验证自己加内层 id、自己整帧 XOR 的同一套错误约定；对真实客户端帧（无论 LE 还是当前 BE 帧）`parseSC` 抛 `len`。这个 ALL_OK **不能作为与真实客户端兼容的证据**。
3. 对 10006 实证：`frame_sim.parseSC` 对服务端 10006（`0101010526172617`）和真实 LE 10006（`0501010117262617`）均抛 `len`（已实际运行）。
4. 另外，`integration/kova-verify/run.mjs` 已改用新的 seq/无内层 id 结构（lines 122-135），但仍用 DataView 默认大端（W/R 类 29-58 行），所以它同样只能验证“服务端大端自洽”，无法发现 P0；需要一并改为小端。

---

## 9. 问题清单（不改代码）

### P0（阻塞真实客户端，必须修）整数字节序错误：真实客户端小端，实现大端

- 位置：
  - `private-server/src/codec/index.js:80-83`（Writer 的 u16/i16/u32/i32 全传 `false`）
  - `private-server/src/codec/index.js:122-127`（Reader 的 u16/i16/u32/i32 全传 `false`）
  - `private-server/src/codec/index.js:202-206`（int64 写低/高字，经上述方法 → 大端）
  - `private-server/src/codec/index.js:378-379`、`396-397`、`412-413`、`431-433`（帧头 totalLen/id）
  - 根因文档：`integration/verify-dsh/CONTRACTS.md:11`（“DataView 默认大端”）、`integration/SWARM-CONTRACT.md:20`（“全部大端”）、`integration/verify-dsh/swarm-plan.md:15`
  - 被测试固化：`private-server/test/codec/fields.test.mjs:54`、`frames.test.mjs:51-52,315-316` 等
- 复现：
  ```bash
  cd <server-root>/private-server
  node src/main.js --http-port 18388 --ws-port 19301 --data-dir /tmp/xk-vfy-data
  # 另一个终端
  cd <server-root>/integration/verify-swarm/base
  node test-ws.mjs --mode le --port 19301 --http 18388
  ```
  或直接看抓包：`node test-ws.mjs --mode le ...` 输出 `totalLen=67108864 (0x4000000)`、服务端首包 hex `0101010526172617`
- 期望：真实客户端读到 totalLen=4、id=10006、s2e3q=39、k2e3y=22，切 key=22 并发 10002；10006 线字节应为 `0501010117262617`
- 实际：真实客户端读到 totalLen=67108864，`checkDatas` 等待更多字节 → 永不发 10002/10000 → A5 卡死。**A5–A7 在真实客户端下整体不成立**
- 修复方向（仅建议）：`codec/index.js` 所有 DataView 的 littleEndian 参数改为 `true`（或统一重构为小端 helper），覆盖帧头、string u16 长度、所有整型与 int64 两个字；同步更新 codec 测试向量、`verify-dsh/ws_client.mjs`/`frame_sim.mjs`、`kova-verify/run.mjs` 的端序；修后必须用真实客户端语义客户端重跑本报告所有 WS 用例

### P1（验收证据失效）verify-dsh 客户端与帧模拟器不支持真实客户端

- 位置：`integration/verify-dsh/ws_client.mjs:9,13-20,82-107`；`integration/verify-dsh/frame_sim.mjs:19-27,40-58`
- 复现：`node integration/verify-dsh/ws_client.mjs --port 19301 --uid vfy-final-wsclient` → 实际 `FAILED 4/4`（见 §8）；`frame_sim.mjs` 自检 `ALL_OK` 但其约定与真实源码不符
- 期望：兼容真实客户端（seq、无内层 id、首包 key=1、encodeByKey 语义、小端 END）
- 实际：五项均按旧约定实现；即使服务端修好，也无法通过其验收
- 另外 `CONTRACTS.md` §2/§3 的帧描述仍与 SWARM-CONTRACT §0.3 相矛盾（虽 SWARM 说以 §0.3 为准，但 CONTRACTS 在文件头被写成“优先级最高”），会继续误导 worker/verifier。建议协调者统一修订 `CONTRACTS.md`、`swarm-plan.md`、`frame_sim.mjs`、`ws_client.mjs`

### P2（验收工具共同盲区）kova-verify 仍为大端

- 位置：`integration/kova-verify/run.mjs:29-58`（W/R DataView 默认大端）、`122-135`
- 复现：用真实 LE 客户端连接当前实现即失败（P0）；Kova 脚本因自身也是大端，与实现自洽，无法发现
- 期望：独立验收客户端应复刻真实客户端端序；实际：结构已更新但端序未更新，其 PASS 不能证明真实客户端可用

### 备注（非缺陷）
- 最终快照 handlers=168；系统 worker 仍在收尾时曾出现 129→174 的注册表波动。本次最终结果基于稳定 168 的两次启动。
- 本报告所有判定以独立脚本为准，未采用实现者测试的结论。

---

## 10. 未决 / 后续

1. **P0 未修**：本报告只复核、不修改。修复端序后需用 `--mode le` 之类真实客户端语义重跑 A5–A7、批量协议、HTTP、重启持久化。
2. `integration/verify-dsh/ws_client.mjs`、`frame_sim.mjs`、`CONTRACTS.md` §2 仍为旧协议描述；需在各自所有者处更新。
3. 本次未实际启动 Cocos 浏览器/WebView 客户端；帧格式与字段编码由 `cc.1f122.js` 源码独立推导 + 独立客户端仿真验证（未对真实客户端运行时抓包）。
4. 只复核了公用 dispatch 的严格编码回包/坏帧稳定；各 systems 业务语义不在本报告范围（batch 200 个已注册协议在 168 handler 下全部有回包且严格解码，日志无 handler error）。

## 11. 附件/证据文件

- `out/final-summary.json`：最终一键运行汇总、boot 日志摘要、各测试通过数、步骤状态
- `out/final-ws-le.json`：真实客户端（LE）失败证据，含服务端首包 hex、totalLen 读数
- `out/final-ws-main.json` / `out/final-ws-limit.json` / `out/final-ws-restart-*.json`：契约格式链路/上限/重启证据，含 rawFrames 十六进制
- `out/final-http.json` / `out/final-config.json` / `out/final-storage.json`：HTTP/config/storage 明细
- `out/final-wsclient-run.log`、`out/final-frame_sim-run.log`：旧客户端与 frame_sim 实测输出
- `logs/server-final-1.log`、`logs/server-final-2.log`：最终两次服务启动与请求日志（含 batch 与坏帧记录）
- `logs/run-all-final2.log`：最终一键运行 stdout

---

## 2026-12-20 15:45 协调者收尾复跑（P0 已修复）

- 端序已按真实客户端源码修正为**小端**（`private-server/src/codec/index.js` 全部 16/32 位字段与帧头）；`CONTRACTS.md`/`SWARM-CONTRACT.md` 已同步；`frame_sim.mjs`、`ws_client.mjs` 已改为 LE + C→S 带 seq + S→C 无内层 id + 首包 key=1。
- 本 verifier 的 `test-ws.mjs` 契约链路已改 `le:true`，`run-all.mjs` 复跑结果：
  codec 25/25、config 12/12、storage 29/29、http 38/38、wsLe 7/7、wsMain 16/16、wsLimit 16/16、wsRestartMain 8/8、wsRestartLimit 9/9，全部 PASS，exit 0；`ws_client compat step status: 0`。
- 原先报告的 P0（大端）与 P1（ws_client 旧格式）均已修复；`integration/verify-dsh/ws_client.mjs --port 9001` 实测 `ALL_OK 14`。
