# 指尖像素城本地私服 · 使用文档

工作目录：`<server-root>`
最后更新：2026-12-20 21:10（Asia/Shanghai）

> **最新状态（2026-12-20 21:10）**：live server 已重启，系统组 registered=301。
> `private-server` 全量测试 193 项（192 pass / 1 skip / 0 fail）；local-host 测试 32 pass；
> `ws_client` ALL_OK 14、audit 70/70、kova 27/27；
> coverage implemented 262 / partial 45 / stub 1188 / unhandled 7，矩阵 implemented+partial 307（B2 PASS）。
> 已完成：本地宿主账号门/多存档登录、3× 最小渲染倍率、日志默认隐藏、本地支付确认弹窗；
> 新账号引导 100000→100080（guide-engine）、16030/16031 主线任务、16500/16501/16502 领地；
> 160xx 主线冒险；本地假支付 11117/11122/21100、21101/21120/21122/23120/21149、212xx 总商店；
> 主招募 12700/12701；符文/魔宠/圣物子页 12702-12709、12720-12722；13414/13415/13416/13417/13418 与 12015/12016 主城怪 Dmbl 链；
> 主城建筑 133xx（修复/升级/队列/结算/加速/取消/新建/移动/背包/产出/英雄进驻）；
> 商店 P1/P2（月卡/VIP/特权/皮肤/终身卡/限购/每日充值/战令基金/首充/好友分享等，部分活动读为最小占位）；
> 区域解锁 13324/13325/13326；大世界角色活动（Travel 冒险者公会）16300/16301/16302/16303/16304/16306/16307/16309。
> 可选后续：12710/12711 当前客户端不可达；Travel 16305 暂无触发源；部分 P2 活动配置无实例；建议做一次真机 UI 点击验收。

> 说明：以下正文为分阶段实现与审计记录，章节内的数字/状态是当时快照；以本顶部状态块和 `integration/coverage-matrix` 的当前导出为准。

本文档覆盖本地私服的启动、停止、状态、重置、客户端补丁、测试与回滚。
所有 `integration/*.sh` 都以脚本自身位置计算绝对路径，可在任意目录调用。

---

## 0. 当前状态摘要（如实）

- 一键启动脚本已实测：`private-server` + 可选 `local-host` 页面均能启动、健康检查通过、`stop.sh` 能停止并清理进程。
- `private-server` 的 Node 测试（Node 24，`cd private-server && node --test`）当前 **97 pass / 0 fail / 1 skipped**（skipped 是 `test/ws/wire_client.mjs` 辅助文件）；`local-host` shim 测试 **11 pass / 0 fail**。
- 协议覆盖矩阵（`integration/coverage-matrix/coverage-matrix.json`，generatedAt `2026-12-20T10:25:50.821Z`）：
  **1502 个 C→S 协议中 implemented 151、partial 38、stub 1306、unhandled 7**；
  系统组注册 handler 183 个（矩阵 implemented+partial 189，其中 6 个 ws-auth：10000/10002/10004/10005/10006/11716
  由 `ws/gateway.js` 特判实现，不计入 systems dispatch 注册表；B2 一致性校验已 PASS）。`unhandled` 的 7 个是
  s1toc2 无回包 schema 的 cs-only id（11603/11607/17104/21206/22208/23136/30010）。
- 本地宿主浏览器：无头 Chromium 实测页面加载、shim 注入、`SQSDK.login` 回调、`ip/addr`/`serversV15`/`notices`
  本地重写均成功，请求只到 `127.0.0.1` 与 `blob:`，零外发；但无头软件 GL 下 GPU 进程/WebGL context 反复崩溃，
  导致 Cocos shader 编译失败、白屏，**未显示可视登录页**，这是环境侧阻塞（详见 `local-host/spike/REPORT.md`）。
  协议级“本地启动→登录→选角→进主城”已由 `local-host/spike/mini-client.mjs`（ALL_OK）和独立验收脚本验证。
- `integration/kova-verify/run.mjs` 的最近一次独立验收记录（`integration/evidence/kova-acceptance.md`）
  为 **27 PASS / 0 FAIL**（2026-12-20 15:31 重跑）；`integration/verify-dsh/ws_client.mjs` 已按真实客户端
  LE/seq/无内层 id 帧格式修订并实测 **ALL_OK 14**。
- 本环境没有 `curl`、`ss`、`netstat`；启动/状态脚本内部使用 Node 24 的
  `fetch`/`net`，不依赖这些命令。文档中出现的 curl 命令可按需替换为 Node 写法。

---

## 1. 架构与目录

```
<server-root>/
├── 指尖像素城/                  # 原始只读镜像（app/、remote/、server_root/、_meta/ 等），不要修改
├── private-server/              # 本地游戏服务端：HTTP 网关 + WebSocket 游戏服 + 协议 handler
│   ├── src/main.js              # 入口：--http-port/--ws-port/--data-dir/--host/--root
│   ├── src/{codec,config,http,ws,storage,systems,tools}/
│   ├── test/                    # node --test 测试（codec/config/http/storage/ws）
│   ├── node_modules/ws/         # 唯一第三方依赖
│   └── data/                    # store.json（存档）+ server.json（运行信息）+ backup-*/
├── local-host/                  # 本地宿主（B站宿主 shim + 浏览器启动壳）
│   ├── server.js                # 静态页面服务：/app、/formal、/shim、/web、/api 反代
│   ├── web/                     # 启动页（index.html/main.js/preload.js/boot.js/require.js）
│   ├── shim/index.js            # bl/wx/SQSDK/SQSubscribeSDK 本地实现
│   ├── spike/                   # runtime-spike 证据/报告（REPORT.md 生成后为准）
│   └── test/                    # shim 测试
├── client-patched/              # 由 patch 脚本生成/更新的客户端补丁副本（可随时删除重建）
│   ├── app/                     # 指尖像素城/app 的副本（默认不覆盖已有内容）
│   └── README.md                # patch 脚本生成的说明
└── integration/                 # 本目录：启动/停止/状态/重置/补丁/验收/文档
    ├── start.sh / start-all.sh / stop.sh / status.sh / reset-data.sh
    ├── patch/patch-client.mjs   # 可重复执行的客户端 settings 补丁
    ├── .run/*.pid               # 本脚本启动的进程 PID（关闭后清理）
    ├── logs/server.log, host.log
    ├── kova-verify/run.mjs      # Kova 独立黑盒验收（自带 codec）
    ├── verify-dsh/              # DSH 黑盒验收规格与脚本（只读参考）
    ├── coverage-matrix/         # 协议覆盖矩阵及生成脚本（protocol-coverage 所有）
    ├── evidence/                # 验收证据输出
    └── protocol-usage*/         # 协议使用统计
```

启动后的数据流：

```
浏览器 → local-host :8090
           ├─ /app/**、/formal/**  → 原始 指尖像素城/app、server_root、remote、external
           ├─ /api/** 反代         → private-server :8088 的 /serversV15、/notices、/ip/addr
           └─ 运行期 URL 重写      → xk-cn-reg → /api，cdn-dhxk → 本机，其它外网 → /__blocked 快速失败
游戏客户端 → private-server :8088（HTTP 静态/业务） + ws://127.0.0.1:9001（游戏 WebSocket）
```

`start-all.sh` 的后端地址自动使用当前 `HTTP_PORT`；本地宿主页面默认监听 `0.0.0.0`（手机浏览器/局域网可访问），
启动时会同时打印 `http://127.0.0.1:8090/` 与本机局域网地址；如需仅本机可访问：`XK_HOST_BIND=127.0.0.1 bash integration/start-all.sh`。
通过 local-host 代理访问 `/api/serversV15` 时会把浏览器 Host 透传为 `x-forwarded-host`，返回的 WS 主机名与浏览器访问地址一致（127.0.0.1 或局域网 IP）。

---

## 2. 环境要求

- **Node.js 24**（实测 `v24.22.3`）；ESM 项目。脚本默认 `node`，可用 `NODE_BIN` 指定。
- `private-server` 依赖 **`ws`**（实测 `8.23.4`，已在 `private-server/node_modules/ws`）。
  若缺失，脚本会报错并提示：
  ```bash
  cd <server-root>/private-server
  npm install
  ```
- bash（脚本头均为 `set -euo pipefail`）；本环境需 `seq`、`tail`、`cp`、`date` 等基础命令。
- 启动脚本和健康检查不依赖 `curl` / `ss` / `netstat`（本环境三者都没有，脚本内部用 Node）。
- 原始镜像 `指尖像素城/` 必须保留；`private-server/src/main.js` 启动时读取
  `_meta/xkpro.decoded.json` 与 `server_root/config/*.bin`，所以整个工作区需在位。
- 私有服务端和本地宿主都在本机运行；外网请求由 shim/preload 拦截为本地成功或快速失败。
- 本机 `<external-storage>` 是 FUSE 挂载（`<external-storage>`），**`chmod +x` 返回 0 但权限位固定为 660**，
  可执行位不生效。因此脚本统一用 `bash integration/xxx.sh` 调用，补丁脚本用
  `node integration/patch/patch-client.mjs` 调用；不要依赖 `./integration/start.sh`。

---

## 3. 一键启动

### 3.1 只启动私服

```bash
cd <server-root>
bash integration/start.sh
```

默认：

| 项目 | 默认值 |
|---|---|
| HTTP | `http://127.0.0.1:8088/` |
| WebSocket | `ws://127.0.0.1:9001/`（客户端实际路径 `/xkminirelease_1`，服务端接受任意 path） |
| 数据目录 | `private-server/data` |
| 日志 | `integration/logs/server.log`（每次启动覆盖为本次日志） |
| PID | `integration/.run/server.pid` |
| 绑定地址 | `0.0.0.0`（`--host`） |

行为：

1. 校验端口、Node、`private-server/node_modules/ws`、入口文件；
2. 若 `http://127.0.0.1:<HTTP_PORT>/health` 已返回 `{"ok":true,...}`，打印“已在运行”并退出 0（幂等）；
3. 若 PID 文件存在且对应进程 cmdline 含 `private-server/src/main.js` 但 health 不通，打印错误并提示
   先执行 `stop.sh`；已失效的 PID 文件会被清理；
4. 检查 HTTP / WS 端口是否被其它进程占用，占用则**不自动换端口**，直接报错并提示用环境变量覆盖；
5. 后台 `nohup node private-server/src/main.js --http-port … --ws-port … --data-dir … --host …`，
   stdout/stderr 写入 `integration/logs/server.log`，PID 写入 `integration/.run/server.pid`；
6. 最多等待 20 秒 `/health`；失败时打印日志最后 30 行、终止刚启动的进程、删除 PID 文件并以非 0 退出。

实测输出示例：

```
[start] 启动服务端: HTTP=8088 WS=9001 DATA_DIR=<server-root>/private-server/data
[start] 已启动进程 PID=21263，等待 /health（最多 20 秒）…
[start] 启动成功
  HTTP:  http://127.0.0.1:8088/   （/health 正常）
  WS:    ws://127.0.0.1:9001/   （客户端路径 /xkminirelease_1，任意 path 均可）
  PID:   21263（<server-root>/integration/.run/server.pid）
  数据:  <server-root>/private-server/data
  日志:  <server-root>/integration/logs/server.log
```

健康检查示例（无 curl 时）：

```bash
node -e 'fetch("http://127.0.0.1:8088/health").then(r=>r.text()).then(console.log)'
# {"ok":true,"http":8088,"wsPort":9001}
```

### 3.2 私服 + 本地宿主页面

```bash
cd <server-root>
bash integration/start-all.sh
```

- 先执行 `start.sh`；成功后如果 `local-host/server.js`、`local-host/shim/index.js`、
  `local-host/web/index.html` 存在，再后台启动本地宿主页面服务。
- 默认 `HOST_PORT=8090`，访问地址：`http://127.0.0.1:8090/`；绑 `0.0.0.0` 后同机浏览器用 127.0.0.1，局域网其他设备用启动输出里的 `http://<本机IP>:8090/`。
- 后端自动指向 `http://127.0.0.1:<HTTP_PORT>`（通过 `--backend` 传入）。
- PID 写入 `integration/.run/host.pid`，日志 `integration/logs/host.log`。
- **容错**：local-host 文件缺失、端口被占、启动失败或 15 秒内 `/health` 不通，只打印 warning 并
  清理宿主进程，私服保持运行，`start-all.sh` 仍退出 0。
- `--no-host` 只起私服：
  ```bash
  bash integration/start-all.sh --no-host
  ```
- 重复执行幂等：宿主 `/health` 正常时提示已在运行，不会重复起进程。

实测输出示例（本机）：

```
[start-all] 启动本地宿主页面: http://127.0.0.1:8090/ （backend=http://127.0.0.1:8088）
[start-all] 启动成功
  游戏页面: http://127.0.0.1:8090/   （本地宿主启动壳 + 宿主 shim）
  私服 HTTP: http://127.0.0.1:8088/   WS: ws://127.0.0.1:9001/
  PID: server=21664 host=21829（…/.run/host.pid）
```

页面访问检查：

```bash
node -e 'fetch("http://127.0.0.1:8090/").then(async r=>console.log(r.status, (await r.text()).length))'
# 200 1516
```

> 注意：返回 200 只说明本地宿主页面/静态文件可访问，不代表真实浏览器中的 Cocos 客户端
> 已完成启动与登录。浏览器端结论见 `local-host/spike/REPORT.md`（如已生成）。

---

## 4. 自定义端口、数据目录与日志目录

所有脚本读取环境变量（未设置的用默认值）：

| 环境变量 | 默认值 | 作用 |
|---|---|---|
| `HTTP_PORT` | `8088` | 私服 HTTP 端口；`start.sh`/`start-all.sh`/`status.sh`；patch 脚本也用它作为默认 server 端口 |
| `WS_PORT` | `9001` | 私服 WebSocket 端口 |
| `DATA_DIR` | `<项目>/private-server/data` | 存档目录（`store.json`、`server.json`、`backup-*/`） |
| `LOG_DIR` | `<项目>/integration/logs` | `server.log`、`host.log` |
| `BIND_HOST` | `0.0.0.0` | 私服 HTTP/WS 监听地址（传给 `--host`）；健康检查自动走 127.0.0.1 |
| `HOST_PORT` | `8090` | `start-all.sh` 本地宿主页面端口；`status.sh` 也用它检查宿主 |
| `XK_HOST_BIND` | `0.0.0.0` | 本地宿主监听地址（由 `local-host/server.js` / `start-all.sh --host` 读取；设为 `127.0.0.1` 则仅本机） |
| `NODE_BIN` | `node` | 使用的 Node 可执行文件 |
| `PATCH_SERVER` | `http://127.0.0.1:<HTTP_PORT>/formal/bilibili/` | patch 脚本的 settings.server 目标 |
| `XK_BACKEND` | `http://127.0.0.1:8088` | `local-host/server.js` 自身读取的后端地址（`start-all.sh` 用 `--backend` 显式传入） |
| `XK_ROOT` | `指尖像素城/` | 服务端/本地宿主读取的资源根（`main.js --root` / `local-host --root`） |

示例：

```bash
# 换端口（HTTP 18088 / WS 19001）
HTTP_PORT=18088 WS_PORT=19001 bash integration/start.sh
HTTP_PORT=18088 WS_PORT=19001 bash integration/status.sh
bash integration/stop.sh
```

```bash
# 换数据目录与日志目录（可配合 --no-host）
HTTP_PORT=28088 WS_PORT=29001 \
DATA_DIR=/tmp/xk-data LOG_DIR=/tmp/xk-logs \
bash integration/start-all.sh --no-host
```

```bash
# 同时换本地宿主端口（8090 被占时）
HOST_PORT=18090 bash integration/start-all.sh
```

端口冲突行为：

- `start.sh`：HTTP 或 WS 端口被其它进程占用 → 报错退出 1，提示
  `HTTP_PORT=18088 WS_PORT=19001 bash integration/start.sh`。
- `start-all.sh`：宿主端口被占 → warning 并跳过宿主页面，私服仍启动、退出 0。
- `HTTP_PORT` 与 `WS_PORT` 不能相同。
- 脚本不自动换端口，避免“以为在默认端口”的误会。

---

## 5. 停止 / 状态 / 重置数据

### 5.1 停止

```bash
bash integration/stop.sh
```

- 读取 `integration/.run/server.pid` 和 `integration/.run/host.pid`；
- 先校验 `/proc/<pid>/cmdline` 分别包含 `private-server/src/main.js` 或
  `local-host/server.js`；不匹配则**拒绝 kill**（只清理该 PID 文件并警告），避免 PID 复用误杀；
- 先 `SIGTERM`，最多等 10 秒，仍未退出再 `SIGKILL`；
- 成功后删除对应 PID 文件。没有 PID 文件或进程已退出时幂等跳过。
- **只**管理由 `integration/start.sh` / `start-all.sh` 启动并登记 PID 的进程；其他方式
  （例如 verifier 自己 `node private-server/src/main.js --http-port 18088`）启动的进程不受影响。

### 5.2 状态

```bash
bash integration/status.sh
```

报告：

- `private-server` PID 是否存活及 cmdline 校验结果；
- `http://127.0.0.1:<HTTP_PORT>/health` 的 HTTP 状态和响应体；
- WS 端口 `127.0.0.1:<WS_PORT>` TCP 是否可连接；
- 本地宿主（若存在）PID、`/health`（含 `backendHealth`）与端口状态；
- `integration/logs/server.log` 最后 15 行、`host.log` 最后 8 行。

默认端口/目录可用环境变量覆盖，需与启动时一致：

```bash
HTTP_PORT=18088 WS_PORT=19001 bash integration/status.sh
```

### 5.3 重置存档（谨慎）

```bash
# 先停止服务
bash integration/stop.sh
# 备份并删除存档
bash integration/reset-data.sh --yes
```

规则：

- 必须显式传 `--yes`（或 `-y`）；否则打印用法并以退出码 2 结束，不做任何修改；
- 服务端仍在运行（PID 文件指向的本项目进程存活）时拒绝执行（退出码 1），避免备份不一致；
- 若 `DATA_DIR/store.json` 存在：先 `cp -p` 到 `DATA_DIR/backup-<YYYYMMDD-HHMMSS>/store.json`；
- 删除 `DATA_DIR/store.json` 与 `DATA_DIR/server.json`；
- **不删除** `node_modules`，不删除整个 `data/` 目录，也不删除 `backup-*` 目录；
- 恢复存档：停止服务后把 `backup-*/store.json` 复制回 `DATA_DIR/store.json`（可选同时删除
  `server.json`，下次启动会重新写入运行信息）：
  ```bash
  bash integration/stop.sh
  cp -p private-server/data/backup-<时间戳>/store.json private-server/data/store.json
  bash integration/start.sh
  ```
- 可用 `DATA_DIR` 指向别的数据目录，但脚本只操作 `store.json`、`server.json`。

实测（`reset-data.sh --yes`）：

```
[reset] 已备份: …/private-server/data/store.json -> …/private-server/data/backup-20261220-150242/store.json
[reset] 已删除: …/private-server/data/store.json
[reset] 已删除: …/private-server/data/server.json
[reset] 完成。node_modules 与 data 目录本身未删除。
```

---

## 6. 客户端补丁脚本（client-patched）

脚本：`integration/patch/patch-client.mjs`（可执行，Node ESM）。

```bash
cd <server-root>
node integration/patch/patch-client.mjs
# 参数化本地地址：
node integration/patch/patch-client.mjs --http-port 18088
node integration/patch/patch-client.mjs --server http://127.0.0.1:18088/formal/bilibili/
# 只预览不写入：
node integration/patch/patch-client.mjs --dry-run
```

行为：

1. 把 `指尖像素城/app` 复制到 `client-patched/app`（首次/目标不存在时）；
2. 把 `client-patched/app/src/settings.ad377.json` 的 `server` 改为本地地址，默认
   `http://127.0.0.1:8088/formal/bilibili/`（只替换该字符串，尽量保持原文件其余字节）；
3. 写 `client-patched/README.md`；
4. **不修改** `指尖像素城/**`；
5. **幂等**：`client-patched/app` 已存在时默认不覆盖、不删除，只更新 settings 补丁；重复执行
   结果一致；
6. 若 `client-patched/app` 已存在但缺少 `src/settings.ad377.json`（疑似与其它 worker 产物冲突），
   脚本跳过复制和改写并给出提示，不会 `rm -rf` 整个目录；
7. 仅当显式 `--force` 时，先备份现有 `client-patched/app` 到
   `client-patched/backup/app-<时间戳>/`，再从原始 `app` 重新复制。

**推荐继续使用本地宿主**（`bash integration/start-all.sh` → `http://127.0.0.1:8090/`）：
本地宿主直接加载原始 `指尖像素城/app`，在响应时改写 `settings.server`，并在运行期重写
`xk-cn-reg`/`cdn-dhxk` 外网地址、拦截其它外网请求。因此正常使用**不需要** `client-patched/app`。
`client-patched/app` 仅用于需要“静态文件内 settings 已指向本地”的另类托管场景；只改
`settings.server` 不等于完整离线可玩（业务 HTTP 仍需 preload 的 URL 重写或等价代理），
且必须通过 HTTP 访问，不能用 `file://`。详见生成的 `client-patched/README.md`。

---

## 7. 运行测试与验收

### 7.1 private-server 测试（Node 24）

```bash
cd <server-root>/private-server
node --test
```

**不要**写成 `node --test test/`：Node 24 会把目录参数当作测试文件并报错
（实测 `node --test test/` 退出码 1；`node --test` 正常自动发现 `test/` 下测试）。
当前 `private-server/package.json` 的 `"test": "node --test test/"` 仍是旧写法，
请直接用 `node --test`；是否更新 package.json 由协调者决定。

本次实测结果（2026-12-20）：

```
ℹ tests 58
ℹ pass 58
ℹ fail 0
```

覆盖 codec、config、HTTP handler、storage 持久化、WS 网关（含 `test/ws/blackbox-main.mjs`
真实握手 10006/10002/10000/10004/11716/10005/10003、重连、心跳踢线、坏帧容错）。

单独跑某个测试文件可以用文件路径，例如：

```bash
cd <server-root>/private-server
node --test test/ws/gateway.test.mjs
```

### 7.2 local-host shim 测试

```bash
cd <server-root>
node --test local-host/test/shim.test.mjs
```

本次实测：

```
ℹ tests 11
ℹ pass 11
ℹ fail 0
```

覆盖 `bl.*` 回调、本地存储、`bl.request` 零真实网络、`SQSDK` shape、
`SQSubscribeSDK`、`wx` 兼容以及 vm 中加载真实 `app/gamebridge.js` 顶层不报错。

### 7.3 Kova 独立黑盒验收

```bash
cd <server-root>
node integration/kova-verify/run.mjs
# 可换端口，但必须空闲；该脚本会自己启动/重启/停止被测服务：
node integration/kova-verify/run.mjs --http 28088 --ws 29001
```

注意：

- 脚本**自己**用 `--data-dir integration/kova-verify/tmp-data` 启动 `private-server`，
  不读取/不依赖本目录的 `start.sh` PID 文件；默认使用 `18088/19001`；
- 运行前确认端口空闲（其它 verifier 可能也在用 18088/19001），否则会失败；
- 它会写入/覆盖 `integration/kova-verify/tmp-data/*` 和 `integration/evidence/kova-acceptance.{json,md}`、
  `server-run*.log`；
- 最近一次既有记录：`27 PASS / 0 FAIL`（见 `integration/evidence/kova-acceptance.md`，
  后续改动后请重新运行确认）。

### 7.4 协议覆盖矩阵

```bash
cd <server-root>
node integration/coverage-matrix/generate.mjs
node integration/coverage-matrix/check-consistency.mjs
```

- 矩阵以 `指尖像素城/_meta/xkpro.decoded.json` 的 **1502 个 c1tos2 id** 为准，
  按 `implemented / partial / stub / unhandled` 与处理函数路径列表；
- 生成脚本会改写 `integration/coverage-matrix/**`（protocol-coverage worker 所有），
  集成 worker 未在文档编写时运行它，以免与其它 worker 并发冲突；
- **当前快照（`coverage-matrix.json` generatedAt `2026-12-20T10:25:50.821Z`）**：
  implemented 151 / partial 38 / stub 1306 / unhandled 7，系统组已注册 handler 183（矩阵 implemented+partial 189，含 6 个 ws-auth 特判）；
  B2 `check-consistency.mjs` PASS（矩阵 implemented+partial 189 == 实时注册表 183 + ws-auth 6）；
- 系统 worker 完成后已重新运行 `generate.mjs`、`check-consistency.mjs`、`kova-verify/run.mjs` 与全量测试，证据见
  `integration/evidence/`、`integration/coverage-matrix/`、`integration/verify-swarm/`。

### 7.5 黑盒 WS 客户端（手工参考）

```bash
cd <server-root>
# 先启动私服，例如 bash integration/start.sh（默认 WS 9001）
node integration/verify-dsh/ws_client.mjs --host 127.0.0.1 --port 9001
```

注意：`integration/verify-dsh/ws_client.mjs`（及 `frame_sim.mjs`、`CONTRACTS.md`）已于 2026-12-20 15:25
按真实客户端源码修订（小端、C→S `[3+len][id][seq][codec]`、S→C 无内层 id、首包 key=1、10003 由服务端推送），
实测 `ws_client.mjs --port 9001` → **ALL_OK 14**。独立验收仍以 `integration/kova-verify/run.mjs`
（不 import 服务端 codec）和 `private-server/test/ws/` 为准。

### 7.6 手工 HTTP/健康检查

```bash
# 私服健康
node -e 'fetch("http://127.0.0.1:8088/health").then(r=>r.json()).then(console.log)'
# 静态路由（应与 server_root 文件逐字节一致）
node -e 'fetch("http://127.0.0.1:8088/formal/bilibili/ver.json").then(r=>r.text()).then(console.log)'
# 本地宿主页面
node -e 'fetch("http://127.0.0.1:8090/").then(async r=>console.log(r.status, await r.text().then(t=>t.slice(0,80))))'
```

如环境装了 curl，可直接：
```bash
curl -s http://127.0.0.1:8088/health
curl -s http://127.0.0.1:8090/health
```

---

## 8. 回滚方式

本方案不修改原始镜像；回滚只需移除生成物并停止服务。

```bash
cd <server-root>

# 1) 停止由本目录启动的两类进程
bash integration/stop.sh

# 2) 如需保留存档备份，先把备份复制到安全位置（可选）
#    data/backup-*/ 在删除 data 时会一并丢失
cp -a private-server/data/backup-* <backup-dir>/ 2>/dev/null || true

# 3) 删除本地存档与运行数据（private-server/data 为运行生成物）
rm -rf private-server/data

# 4) 删除客户端补丁副本（可由 patch 脚本随时重建）
rm -rf client-patched

# 5) 可选：清理本目录日志与 PID
rm -rf integration/.run integration/logs
```

- `指尖像素城/**` 原镜像**只读未改**；不要为回滚删除或替换它。
- `private-server/node_modules`、源码、`local-host`、`integration` 脚本本身不属于生成的
  存档/补丁，通常保留。
- 若只想重置存档而不是彻底删除，优先使用 `bash integration/reset-data.sh --yes`（会先备份）。
- 回滚是幂等的：重复执行无风险（相应的生成物已不存在时 `rm -rf` 无害）。
- `client-patched` 可能含其它 worker（runtime-spike 等）的产物；删除前应确认其中没有你需要
  保留的非本脚本生成文件。本脚本自身的产物仅为 `client-patched/app` 与 `client-patched/README.md`。

---

## 9. 已知限制与验收状态

### 9.1 协议与业务系统

- 协议表共 1502 个 C→S、1634 个 S→C；当前覆盖矩阵：implemented 151 / partial 38 /
  stub 1306 / unhandled 7，系统组注册 handler 183（矩阵 implemented+partial 189，含 6 个 ws-auth 特判）。核心玩家/背包/货币/英雄/任务/邮件、
  战斗/竞技场/爬塔/远征、公会/好友/聊天/排行、商店/抽卡/活动/签到/战令/充值禁用均有真实状态实现；
  其余 1306 条为 dispatcher 通用占位（schema 合法默认包，未实现业务语义），7 条 cs-only 无回包 schema 直接忽略。
- 主城建筑：`13300` 已替换为官服真实 13300 回包（38 个建筑位，uid 101-138，state=1，uid 112 level=1，坐标/字段均为官服值）；
  `16500` 返回官服任务列表（204=5、203=0、202=0、201=0）；`13304/13307` 按官服语义返回
  （13307 的 build_arch_count/arch_count 是建造队列 0/1，不是建筑总数）。建筑修复、升级、移动等写协议（13305/13306 等）尚未实现。
- 官服调试口与抓包：通过 Laya/V8 inspector 暴露的本地调试口当前为 `http://127.0.0.1:4000/json`
  （依赖游戏进程与 proot 转发；抓包文件见 `official-capture/`，详见 `evidence/FINAL-REPORT.md` 第 11 节）。
  16000/16010/16011/16020/16200 已按官服初始回包接入（battle/guide.js 与 core/task.js）；主线写协议仍为占位。
- stub 的通用占位回包策略与未注册 id 的行为（不崩会话）已由测试覆盖；但 B1–B5/C1–C7
  的最终通过情况需在系统 worker 完成后重跑覆盖矩阵和验收脚本确认。
- 上报类外部接口按契约在本地返回成功/空数据；本地宿主 `bl.request` 测试保证不触发真实网络，
  但完整的 A9 断网/代理验收由 verifier 执行，集成 worker 未在此处重复证明。

### 9.2 本地宿主与浏览器启动

- 当前 `local-host/server.js` 提供启动壳页面、静态客户端/资源路由、`/shim` 与 `/api` 反代；
  集成自测验证 `GET /` 返回 200、`/health` 返回 `ok:true` 且 `backendHealth:200`。
- 浏览器结论（`local-host/spike/REPORT.md`，2026-12-20 15:30）：无头 Chromium 153/161 均可加载启动壳、
  注入 shim、初始化 Cocos、调用本地 SQSDK.login 并把 ip/addr、serversV15、notices 重写到本机 /api，
  零外网请求；但软件 GL（SwiftShader/llvmpipe）下 GPU 进程/WebGL context 在引擎初始化阶段反复崩溃，
  shader 编译全失败、白屏，**未能显示可视登录页**。
- 因此无头环境不能表述为“浏览器可玩”。用户手机 Edge（Adreno 740 硬件 GL）已实测进入主城并显示 UI；无头软件 GL 仍因 WebGL context 崩溃，不能替代真机复验。协议级完整链路已验证。

### 9.3 客户端补丁

- `patch-client.mjs` 只替换 `settings.ad377.json` 的 `server` 字段，**不**负责替换
  `xk-cn-reg.akbing.com` 的业务 HTTP 主机名；后者依赖本地宿主 `preload.js` 的运行期 URL
  重写或等价代理。补丁副本默认不覆盖已存在内容，推荐仍使用本地宿主页面。

### 9.4 工具环境

- 本环境无 `curl`/`ss`/`netstat`/`lsof`/`fuser`；启动、状态脚本已改用 Node 实现，不依赖它们。
- `private-server/package.json` 的 `npm test` 使用 `node --test test/`，在 Node 24 下会失败；
  请直接 `cd private-server && node --test`。这是服务端所有者文件的已知问题，集成 worker
  未修改（在可写范围外）。

---

## 10. 故障排查

| 现象 | 原因 / 处理 |
|---|---|
| `缺少 ws 依赖` | `cd private-server && npm install` 或确认 `private-server/node_modules/ws/package.json` 存在 |
| `HTTP 端口 8088 已被其他进程占用` | 换端口：`HTTP_PORT=18088 WS_PORT=19001 bash integration/start.sh`；或先找到并停止占用者 |
| `PID 文件指向的进程仍在运行…但 /health 无响应` | 先 `bash integration/stop.sh`，再查看 `integration/logs/server.log` |
| `等待 /health 超时` | 查看服务端日志最后 30 行；常见为系统 worker 正在改代码导致启动异常，稍后重试 |
| `start-all.sh` 打印宿主 warning 但仍成功 | 预期的容错行为；私服正常。检查 `HOST_PORT` 是否被占，或 local-host 文件是否尚未就绪 |
| `stop.sh` 显示 cmdline 不匹配、未 kill | 防止 PID 复用误杀；确认进程是否是本脚本启动的。其它 worker/verifier 启动的服务请手动处理 |
| `/health` 能访问但 `stop.sh` 说无 PID 文件 | 该进程不是由本目录脚本启动（例如 verifier 临时实例）；`stop.sh` 只管理自己的 PID 文件 |
| `reset-data.sh` 提示缺少 `--yes` | 使用 `bash integration/reset-data.sh --yes`（并要求服务已停止） |
| 浏览器打开页面白屏/停在加载 | 查看页面 boot 日志与 `local-host/spike/REPORT.md`；本集成脚本只保证服务和页面 HTTP 可达 |
| 覆盖矩阵显示 0 implemented | 矩阵是较早快照，等待 system worker 完成后按 §7.4 重新生成 |

---

## 11. 集成脚本自测记录（2026-12-20，实测）

以下均为真实执行摘要：

1. `bash integration/start.sh` → exit 0；`GET /health` → `{"ok":true,"http":8088,"wsPort":9001}`；
   再次执行 → “本地私服已在运行（/health 正常，PID=21263），无需重复启动。”
2. `bash integration/stop.sh` → `SIGTERM` 后进程退出、PID 文件清理；
   `kill -0 21263` 已不存在；`/health` 复测 `ECONNREFUSED`；8088/9001 端口关闭。
3. `bash integration/start-all.sh` → exit 0；本地宿主 PID=21829；
   `GET http://127.0.0.1:8090/` → HTTP 200、`text/html`、1516 字节；
   `GET /health` → `ok:true`、`backendHealth:200`；`bash integration/stop.sh` 后两个 PID 均退出，
   `integration/.run` 清空，8088/9001/8090 端口均关闭。
4. `HTTP_PORT=28088 WS_PORT=29001 bash integration/start-all.sh --no-host` → 成功；使用自定义
   `DATA_DIR`/`LOG_DIR`（`/tmp/xk-integration-selftest-*`）时数据与日志写到指定目录；
   `--no-host` 下无 `host.pid`；`stop.sh` 正常退出。
5. 端口占用测试：在 28088 / 29001 上占用时，`start.sh` 分别以退出码 1 报
   “HTTP/WS 端口…已被其他进程占用”，未启动服务。
6. `node integration/patch/patch-client.mjs` → 复制 86 个文件；settings.server 变为
   `http://127.0.0.1:8088/formal/bilibili/`；原 `指尖像素城/app/src/settings.ad377.json`
   仍为 `https://cdn-dhxk.akbing.com/formal/bilibili/`；再次执行输出“已存在：不覆盖…只更新
   settings 补丁 / 已是目标值，无需改写”，`sha256sum` 未变。
7. `bash integration/reset-data.sh`（无 `--yes`）→ exit 2 并打印用法；
   `bash integration/reset-data.sh --yes`（服务停止后）→ 备份 `store.json` 到
   `data/backup-20261220-150242/`，删除 `store.json` 和 `server.json`；`node_modules/ws` 仍在。
   服务运行时执行会被拒绝（退出码 1）。
8. `cd private-server && node --test` → 58 pass / 0 fail；
   `node --test local-host/test/shim.test.mjs` → 11 pass / 0 fail。
   `cd private-server && node --test test/` → 失败（Node 24 目录参数问题）。
