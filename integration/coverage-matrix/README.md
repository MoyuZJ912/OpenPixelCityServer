# 协议覆盖矩阵（protocol-coverage / W10）

本目录只读分析客户端协议表与客户端源码片段，并由脚本实际执行 `private-server` 的系统注册表，生成 1502 个 C→S 协议的覆盖状态。**严格以 `_meta/xkpro.decoded.json` 的 `c1tos2` 为准**；`10003`/`10001` 仅存在于 `s1toc2`，不在 1502 行里（`10003` 由服务端在 `10005` 成功后主动推送）。

## 文件

| 文件 | 说明 |
|---|---|
| `coverage-matrix.json` | 1502 行完整矩阵。每行：`id / group / status / handlerPath / note / responseSchema / usageSnippet`，另附 `csFields / tags / controllers / modules / usageKinds / registered`。顶层有 `counts` 与 `registration`。 |
| `coverage-matrix.md` | 按状态、组统计；已实现/部分实现清单；按组列出的未实现清单（stub+unhandled）。 |
| `group-guide.md` | 四组高价值协议语义参考：主题、依据（去混淆字段名、bundle 模块名、控制器名、客户端 call/recv 片段关键词）、当前状态。 |
| `registration-export.json` | `coverage-export.js` 的原始 JSON 输出（B1/B2 证据，含 warning/registration 信息）。 |
| `generate.mjs` | 生成以上三份产物（同时写 `registration-export.json`）。 |
| `check-consistency.mjs` | B2 一致性校验：实时注册表 implemented+partial 集合 vs 矩阵，逐 id status/handlerPath 比对，输出 PASS/FAIL，退出码 0/1。 |
| `b5-suggest.mjs` | B5 建议测试：对 unhandled / 未知 / （可选）stub 协议发送随机 payload，验证不崩且 10002 心跳仍正常。默认 dry-run，`--live` 才连接；live 客户端按 SWARM-CONTRACT §0 当前帧格式（首包 key=1、C→S 含 seq、S→C 无内层 id）。 |
| `evidence-b2-check.txt` | 最近一次 `check-consistency.mjs` 的 PASS 输出。 |
| `evidence-b5-live.json` | 2026-12-20 临时端口实测 B5 的完整结果（含 9/9 检查与 74 帧 stub 抽样）。 |
| `../../private-server/src/tools/coverage-export.js` | 真实加载 codec/config/storage/dispatch、执行 `registerAll` 并导出注册表的脚本；动态 import 失败会降级并报告。 |

## 命令

```bash
cd <server-root>

# 重新生成矩阵（系统 worker 完成/更新后由协调者运行）
node integration/coverage-matrix/generate.mjs

# B2 一致性校验（PASS 退出码 0，FAIL 退出码 1）
node integration/coverage-matrix/check-consistency.mjs

# 仅导出服务端注册表（JSON 到 stdout；--out 写文件）
cd private-server && node src/tools/coverage-export.js --out /tmp/registry.json

# B5 dry-run（列出目标与随机用例）
node integration/coverage-matrix/b5-suggest.mjs

# B5 实测（需服务端已启动，端口换成实际 WS 端口）
node integration/coverage-matrix/b5-suggest.mjs --live --port 9001
# 连 stub 协议也抽样
node integration/coverage-matrix/b5-suggest.mjs --live --port 9001 --include-stub
```

## 状态口径（与 ACCEPTANCE B1–B3 对齐）

- `implemented`：dispatch 注册了真实 handler，有业务状态/持久化逻辑；不能把固定回包标成 implemented。
- `partial`：dispatch 注册了 handler，但只实现部分读写或仍有明确限制。
- `stub`：dispatch 未注册（或注册状态为 stub）；同 id 的 `s1toc2` 有 schema，dispatch 走通用默认回包。
- `unhandled`：dispatch 未注册且 `s1toc2` 无同 id schema；dispatch 忽略，不发包、不崩溃。

最终矩阵（2026-12-20 15:40，系统组完成后）真实统计：`implemented=151, partial=25, stub=1321, unhandled=7`；已注册 handler 170（6 个 ws-auth 计入 implemented，但不在 dispatch 注册表）。7 个 cs-only id 为 `11603, 11607, 17104, 21206, 22208, 23136, 30010`。

注意：`ws_auth` 的 10000/10002/10004/10005/10006/11716 由 WS 网关特判、不在 systems dispatch 注册表；矩阵中记为 `implemented` 且 `handlerPath=ws/gateway.js`（registered=false）。B2 实时注册表口径已把 ws-auth 处理集合与 dispatch 注册表合并，`check-consistency.mjs` 通过。`10003` 若被注册，会出现在 `registration.extraRegisteredNotInC1tos2`，不计入 1502 行。

## B5 实测记录

2026-12-20 用临时数据目录/临时端口启动 `private-server/src/main.js`（systems 仍为占位），运行
`node integration/coverage-matrix/b5-suggest.mjs --live --port 19001`：
17 个目标 id（7 个 unhandled cs-only + 10 个未知 id）×3 = 51 帧随机 payload 后，10002 心跳连续两次正常，连接保持，PASS（9/9 项检查）。加 `--include-stub` 抽样 20 个 stub 时 74 帧同样 PASS。服务端对随机 payload 的 schema 解码错误只记录日志，不崩进程。

## 语义参考的局限

`group-guide.md` 的语义是**推测**：字段名通过去掉混淆数字还原；模块名来自 bundle 中 `bc1ToSer/bc1ZcNet/bc1zcMes(id)` 最近的上一个 `System.register`；片段关键词来自 `protocol-usage.json`。高价值列表按加权证据排序，用于确定优先实现顺序，不代表协议已经实现或语义一定正确。组划分未改动 `group-assignment.json`。
