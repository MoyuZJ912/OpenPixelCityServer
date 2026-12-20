# 指尖像素城本地私服 · DSH 独立验收清单

范围：`private-server/`、`local-host/`、`client-patched/`、`integration/`（由 Antigravity 蜂群实现）。
本文件与 `CONTRACTS.md` 是 DSH 的黑盒验收规格；证据目录 `integration/verify-dsh/evidence/`。

## A. 阻断级（不通过即非可用）

| # | 用例 | 通过标准 | 证据 |
|---|---|---|---|
| A1 | CDN/客户端完整性 | `sha256sum -c SHA256SUMS.txt --quiet` OK；remote 15118、server_root 199 | 命令输出 |
| A2 | 一键启动 | 一条命令起 HTTP+WS，日志出现监听地址；进程退出码 0 前不报错 | 启动日志 |
| A3 | 静态路由 | `GET /formal/bilibili/ver.json` 内容与 `server_root/ver.json` 逐字节一致（**chkVer 仍为空串**）；`/formal/bilibili/config/<name>.bin` ≥197 个且与 `server_root/config/` 一致；`/formal/bilibili/remote/xklcres/config.9380b.json` 可达 | curl 输出 |
| A4 | HTTP 接口 | `GET /ip/addr?...` 返回 `{"data":{city_name,...}}`；`POST /serversV15` 返回 `{"data":{ds,wss,wh,ms,pld}}`，`ds[0]` 含 `pf,sid,sn,h,port,state,isWss,ot`，`isWss:false`、`h` 指向本机、`port` 为 WS 端口、`wss:false`；`POST /notices` 返回 `{"data":[...]}`。签名错误时明确拒绝或忽略（记录实际行为） | curl + 签名脚本 |
| A5 | WS 10006 | WS 连接后首帧为 protoId=10006；帧布局符合 `CONTRACTS.md` §2（`totalLen=2+2+codecLen`，payload 含内层 protoId，整帧 XOR 首尾 32 字节，密钥 22） | 抓包十六进制 |
| A6 | WS 登录握手 | 用真实客户端字节格式发 10002 → 回 `{t2i3me}`；发 10000 → 回 `c2o3de=1`、`c2l3ient_ver` 回声、`p2l3ayer_list` 数组、`open_time`；空列表发 10004 → 回 `c2o3de=1` 角色字段 → 自动 11716 → `c2o3de!=0`；发 10005 → `c2o3de!=0` | 自写客户端脚本 + 抓包 |
| A7 | 选角/进主城 | `p2l3ayer_list` 非空时发 10005 进入成功；10003 回包 fields 符合 `s1toc2['10003']`；进入后客户端继续发业务 C→S 且服务端回包不报解码错误 | trace |
| A8 | 本地宿主 | `local-host` 启动页在断网（无外网）下加载客户端到登录页；`window.SQSDK`/`bl`/`wx`/`SQSubscribeSDK` 注入成功；`SQSDK.login` 回调 shape 满足 `xkbilibilipf`（uid/token/pid/gid） | 控制台日志/截图 |
| A9 | 无外发 | 断网环境（或代理只放行本地）下无任何发往 `8rn4u.com`、`bilibili.com`、`biligame.com`、`37.com.cn`、`shanyu`、`37hwin`、`akbing.com` 外网的请求；上报类 `bl.request` 返回 success | 网络日志/代理日志 |
| A10 | 持久化 | 创建角色/进主城后重启服务端，10000 的 `p2l3ayer_list` 仍含该角色；关键进度保留 | 两次 trace 对比 |

## B. 协议覆盖（1502 个 C→S）

| # | 用例 | 通过标准 |
|---|---|---|
| B1 | 覆盖矩阵文件存在 | `private-server/` 或 `integration/` 中有矩阵，列出 `_meta/xkpro.decoded.json` 的 **全部 1502 个 c1tos2 id**，每行状态 `implemented/partial/stub/unhandled` + 处理函数路径 |
| B2 | 矩阵与代码一致 | 从服务端代码提取已注册 handler id 集合，与矩阵 `implemented+partial` 集合一致（脚本比对） |
| B3 | 自检无谎言 | 对每个 id 分类：核心（登录/主城/角色/背包/货币/任务/邮件/英雄）必须 implemented 且有测试；其余若 stub 必须注明策略（回包/忽略）且不能标注 implemented 而实际回显固定包 |
| B4 | 抽样回包合法性 | 随机抽 30 个 implemented 协议：用表字段构造 C→S 包，服务端回包（若有）能按 `s1toc2` 反解，字段不缺失、不越界 |
| B5 | 未注册协议不崩 | 对 unhandled id 发随机数据包，服务端不崩溃/不污染后续会话（随后 10002 心跳仍正常） |

## C. 宿主与业务系统（按模块）

| # | 用例 | 通过标准 |
|---|---|---|
| C1 | 主城关键协议 | 进入主城后首轮 C→S（以 trace 为准）全部有合法回包 |
| C2 | 背包/货币/任务/邮件/英雄 | 至少每系统 1 条写操作 + 读操作一致性（写后读回显） |
| C3 | 战斗/关卡 | 发起战斗与结算协议有响应且不报错（不要求真实玩法逻辑，要求协议合法） |
| C4 | 公会/社交/排行 | 同上 |
| C5 | 抽卡/商店/活动/签到 | 购买/领取后数据变化且持久化 |
| C6 | 上报类 | 37/B站/三方上报统一 success，不落外网 |
| C7 | 支付 | 按文档：返回成功或禁用提示，不能卡死 |

## D. 交付物

- `private-server/`（可运行，含 README 启动方式、回滚方式）
- `local-host/`（启动壳 + shim）
- `client-patched/` 或 patch 脚本（可重复执行）
- `integration/` 启动脚本 + 总 README（启动、回滚、测试命令）
- 协议覆盖矩阵 + 测试证据（trace、截图、日志）
- 覆盖矩阵生成脚本、黑盒测试脚本（在 `integration/verify-dsh/` 由 DSH 提供独立版本）

## E. 验收执行顺序

1. 只读体检：A1、A3、A4（curl 层面，不依赖客户端）。
2. 协议层：A5→A6→A7（用 DSH 自写的最小客户端脚本 `ws-client.mjs`，按 `CONTRACTS.md` 编码）。
3. 端到端：A8→A9→A10（真实客户端或宿主壳）。
4. 覆盖与业务：B1–B5、C1–C7。
5. 交付物检查：D。
