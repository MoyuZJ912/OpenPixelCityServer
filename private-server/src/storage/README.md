# storage — 账号 / 角色持久化

入口：`private-server/src/storage/index.js`

```js
import { createStore } from "./storage/index.js";

const store = createStore({ dataDir: "private-server/data", log });
```

## API（SWARM-CONTRACT §2.5）

- `getOrCreateAccount(uid, meta?)`：uid 数字/字符串都接受，统一存为字符串。
  新建时 `token = local-token-<uid>`，之后保持稳定；`meta` 里的 `channel` 等额外
  字段会合并进 account（`uid/token/players/createdAt/lastLoginAt` 不可由 meta 覆盖）。
  每次调用更新 `lastLoginAt`。
- `getAccount(uid)` / `saveAccount(account)`：账号对象直接读写；`saveAccount` 能
  创建/更新，额外字段原样保存。
- `listPlayers(uid)`：返回该账号的角色对象数组（按创建顺序/id 升序）。
- `createPlayer(uid, { name, sex })`：分配全局唯一 id（从 `100001` 起、uint32 内，
  持久化自增）；`level=1`、`exp=0`、`state={}`、`openTime` 为秒；
  默认 `name = 玩家<id>`、`sex = 1`；单账号上限默认 8，可 `createStore({ maxPlayers })` 配置。
  超限抛 `Error`，`err.code === "PLAYER_LIMIT"`、`err.limit` 为上限。
- `getPlayer(id)` / `savePlayer(player)` / `deletePlayer(id)`：
  `getPlayer` 接受数字、数字字符串或协议 int64 的 `"高~低"` 字符串；
  `savePlayer` 立即原子落盘，并对缺省字段补齐；只传部分字段（如 `{ id, state }`）
  会与内存中的现有角色合并；`deletePlayer` 返回是否删除成功。
- `nextId(kind)`：消费并持久化一个自增 id；`kind` 默认 `player`（100001 起），
  其它 kind 从 1 起，各自独立计数。
- `flush()`：强制再写一次磁盘。`stats()` → `{ accounts, players, file }`。
  `reset()`：清空全部账号/角色/计数器并写回空库。

## 数据与落盘

- 文件：`<dataDir>/store.json`（启动时自动 `mkdirSync(..., { recursive: true })`）。
- 结构：`{ version, savedAt, accounts: {uid: account}, players: {id: player}, counters }`。
- 每个写操作都用「同目录唯一临时文件 + fsync + rename」同步替换；进程被杀后重启
  可恢复，不会读到半截 JSON。
- 启动时若 `store.json` 不是合法 JSON 或顶层结构非法：原文件重命名为
  `store.json.corrupt-<时间>-<pid>.bak`，以空库继续并写回合法空文件，不抛异常。
- 时间戳：`createdAt/lastLoginAt` 为毫秒；`openTime` 为秒。
- `player.state` 为任意 JSON 对象，供各系统保存背包/任务/货币等进度。

## 测试

```bash
cd private-server
node --test test/storage/*.test.mjs
```

测试只使用 `os.tmpdir()` 下的临时目录，不读写 `private-server/data`。
