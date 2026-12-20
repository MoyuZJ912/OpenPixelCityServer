#!/usr/bin/env node
// 指尖像素城 · 客户端补丁脚本（可重复执行、幂等）
//
// 作用：
//   1. 把 指尖像素城/app 复制到 client-patched/app（不改原始镜像）；
//   2. 把 client-patched/app/src/settings.ad377.json 的 server 改为本地私服地址；
//   3. 写 client-patched/README.md。
//
// 安全策略（避免覆盖 runtime-spike 等 worker 已生成的 client-patched 内容）：
//   - client-patched/app 已存在时，默认不复制/不覆盖，只更新其中已有的 settings 补丁；
//   - 若已有 client-patched/app 但缺少 src/settings.ad377.json（冲突严重），跳过 copy 并提示；
//   - 只有显式 --force 才会备份现有 app 后重新复制（备份到 client-patched/backup/app-<ts>/）。
//
// 用法：
//   node integration/patch/patch-client.mjs
//   node integration/patch/patch-client.mjs --server http://127.0.0.1:8088/formal/bilibili/
//   node integration/patch/patch-client.mjs --http-port 18088
//   node integration/patch/patch-client.mjs --force
//   环境变量：PATCH_SERVER / HTTP_PORT
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, "..", "..");
const GAME_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(PROJECT_ROOT, ".."));
const SRC_APP = path.join(GAME_ROOT, "app");
const SRC_SETTINGS = path.join(SRC_APP, "src", "settings.ad377.json");
const PATCH_DIR = path.join(PROJECT_ROOT, "client-patched");
const TARGET_APP = path.join(PATCH_DIR, "app");
const TARGET_SETTINGS = path.join(TARGET_APP, "src", "settings.ad377.json");
const PATCH_README = path.join(PATCH_DIR, "README.md");

const DEFAULT_HTTP_PORT = process.env.HTTP_PORT || "8088";
const DEFAULT_SERVER = `http://127.0.0.1:${DEFAULT_HTTP_PORT}/formal/bilibili/`;

function usage() {
  console.log(`用法: node integration/patch/patch-client.mjs [选项]

选项:
  --server <URL>     settings.server 的目标地址
                     默认 http://127.0.0.1:${DEFAULT_HTTP_PORT}/formal/bilibili/
  --http-port <端口> 用 http://127.0.0.1:<端口>/formal/bilibili/ 作为目标（先于默认值）
  --force            即使 client-patched/app 已存在，也先备份再重新从 指尖像素城/app 复制
  --dry-run          只打印将要做什么，不写文件
  -h, --help         显示本帮助

环境变量:
  PATCH_SERVER       同 --server
  HTTP_PORT          默认私服 HTTP 端口（8088）

说明:
  - 原始目录 指尖像素城/** 不会被修改。
  - client-patched/app 已存在时默认不覆盖，只更新 settings 补丁；只改 settings.server，
    其它文件保持原样。重复执行结果相同（幂等）。
  - 推荐入口仍是本地宿主页面 http://127.0.0.1:8090/（bash integration/start-all.sh），
    它直接加载原始 app 并在运行期改写 settings 与外网地址，不需要 client-patched。
`);
}

let serverArg = process.env.PATCH_SERVER || "";
let httpPortArg = "";
let force = false;
let dryRun = false;

for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i];
  if (a === "--server") {
    serverArg = process.argv[++i] || "";
    if (!serverArg) { console.error("[patch][error] --server 缺少 URL"); process.exit(2); }
  } else if (a.startsWith("--server=")) {
    serverArg = a.slice("--server=".length);
  } else if (a === "--http-port") {
    httpPortArg = process.argv[++i] || "";
    if (!httpPortArg) { console.error("[patch][error] --http-port 缺少端口"); process.exit(2); }
  } else if (a.startsWith("--http-port=")) {
    httpPortArg = a.slice("--http-port=".length);
  } else if (a === "--force") {
    force = true;
  } else if (a === "--dry-run") {
    dryRun = true;
  } else if (a === "--help" || a === "-h") {
    usage();
    process.exit(0);
  } else {
    console.error(`[patch][error] 未知参数: ${a}`);
    usage();
    process.exit(2);
  }
}

function log(...a) { console.log("[patch]", ...a); }
function warn(...a) { console.warn("[patch][warn]", ...a); }

if (httpPortArg) {
  if (!/^\d+$/.test(httpPortArg) || Number(httpPortArg) < 1 || Number(httpPortArg) > 65535) {
    console.error(`[patch][error] --http-port 非法: ${httpPortArg}`);
    process.exit(2);
  }
  serverArg = `http://127.0.0.1:${httpPortArg}/formal/bilibili/`;
}
let server = (serverArg || DEFAULT_SERVER).trim();
if (!/^https?:\/\/[^/\s]+/i.test(server)) {
  console.error(`[patch][error] server 必须是 http(s) URL: ${server}`);
  process.exit(2);
}
if (!server.endsWith("/")) server += "/";

if (!fs.existsSync(SRC_APP) || !fs.existsSync(SRC_SETTINGS)) {
  console.error(`[patch][error] 找不到原始客户端: ${SRC_APP} 或 ${SRC_SETTINGS}`);
  process.exit(1);
}

function patchSettingsFile(file) {
  const original = fs.readFileSync(file, "utf8");
  let parsed;
  try {
    parsed = JSON.parse(original);
  } catch (e) {
    throw new Error(`settings 不是合法 JSON: ${file}: ${e.message}`);
  }
  if (typeof parsed !== "object" || parsed === null || !("server" in parsed)) {
    throw new Error(`settings 缺少 server 字段: ${file}`);
  }
  if (parsed.server === server) {
    log(`settings.server 已是目标值，无需改写: ${file}`);
    return false;
  }
  // 仅替换 "server" 字符串值，尽量保留原文件其余字节/格式（原文件是单行紧凑 JSON）
  const re = /("server"\s*:\s*)"(?:[^"\\]|\\.)*"/;
  let next = re.test(original)
    ? original.replace(re, `$1${JSON.stringify(server)}`)
    : null;
  let ok = false;
  if (next !== null) {
    try {
      const check = JSON.parse(next);
      ok = check && check.server === server;
    } catch { ok = false; }
  }
  if (!ok) {
    // 兜底：解析后重写（可能改变格式，但保证语义正确）
    parsed.server = server;
    next = JSON.stringify(parsed);
    log("按字段改写 settings（保底路径，格式可能变化）");
  }
  if (dryRun) {
    log(`[dry-run] 将把 ${file} 的 server 改为 ${server}`);
    return true;
  }
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, next, "utf8");
  fs.renameSync(tmp, file);
  log(`已更新 settings.server -> ${server}: ${file}`);
  return true;
}

const README_TEXT = `# client-patched — 指尖像素城客户端补丁副本

本目录由 \`integration/patch/patch-client.mjs\` 生成/更新，是**可重复生成**的补丁副本。
原始镜像 \`指尖像素城/**\` **只读、未被修改**。

## 内容

- \`app/**\`：\`指尖像素城/app\` 的副本（按需创建），其中仅
  \`app/src/settings.ad377.json\` 的 \`server\` 字段被改为本地私服地址。
- 目标地址默认 \`http://127.0.0.1:8088/formal/bilibili/\`，可用
  \`node integration/patch/patch-client.mjs --server <URL>\` 或 \`--http-port <端口>\` 重新生成。

## 推荐：继续使用本地宿主页面

正常使用**不需要**直接加载 \`client-patched/app\`：

1. \`bash integration/start-all.sh\` 启动私服（默认 8088/9001）和本地宿主页面；
2. 浏览器打开 \`http://127.0.0.1:8090/\`；
3. 本地宿主（\`local-host/server.js\` + \`local-host/web/preload.js\`）直接加载原始
   \`指尖像素城/app\`，在请求响应时把 \`settings.server\` 改写为本机 origin，并在运行期
   重写 \`xk-cn-reg.akbing.com\` / \`cdn-dhxk.akbing.com\` 等外网地址、拦截未知外网请求。
   因此 origin 镜像保持只读，也不需要维护补丁副本。

\`client-patched/app\` 用于需要“静态文件里 settings 已经指向本地”的场景（例如自己用
普通 HTTP 静态服务器托管该副本）。注意：

- 必须通过 HTTP 访问，不能 \`file://\`；CORS/端口需自行处理；
- 只改 \`settings.server\` 只覆盖 Cocos 静态资源根；\`xk-cn-reg.akbing.com\` 的业务 HTTP
  仍需宿主预加载脚本（\`local-host/web/preload.js\` 的 URL 重写）或本地 DNS/hosts +
  反向代理；直接换静态服务器不等于完整离线可玩；
- WebSocket 地址来自本地 \`serversV15\` 响应（127.0.0.1:9001），无需在此文件配置。

## 幂等与覆盖策略

- 脚本可重复执行：\`client-patched/app\` 已存在时**不覆盖**，只更新其中的
  \`src/settings.ad377.json\`（重复执行结果一致）。
- 若 \`client-patched/app\` 已存在但缺少 \`src/settings.ad377.json\`（例如被其它 worker
  写入了不同结构），脚本跳过 copy 并给出提示，不会 \`rm -rf\` 整个目录。
- 只有显式 \`--force\` 才会先把现有 \`app\` 备份到
  \`client-patched/backup/app-<时间戳>/\`，再从 \`指尖像素城/app\` 重新复制。

## 命令

\`\`\`bash
cd <server-root>
node integration/patch/patch-client.mjs
node integration/patch/patch-client.mjs --http-port 18088
node integration/patch/patch-client.mjs --dry-run
node integration/patch/patch-client.mjs --force
\`\`\`
`;

function writeReadme() {
  const prev = fs.existsSync(PATCH_README) ? fs.readFileSync(PATCH_README, "utf8") : null;
  if (prev === README_TEXT) {
    log("client-patched/README.md 已是最新");
    return;
  }
  if (dryRun) {
    log(`[dry-run] 将写入 ${PATCH_README}`);
    return;
  }
  fs.mkdirSync(PATCH_DIR, { recursive: true });
  fs.writeFileSync(PATCH_README, README_TEXT, "utf8");
  log(`已写入 ${PATCH_README}`);
}

log(`原始客户端: ${SRC_APP}`);
log(`补丁目标:   ${TARGET_APP}`);
log(`server ->   ${server}`);

fs.mkdirSync(PATCH_DIR, { recursive: true });

if (fs.existsSync(TARGET_APP)) {
  if (!fs.existsSync(TARGET_SETTINGS)) {
    warn("client-patched/app 已存在但缺少 src/settings.ad377.json，疑似与其它 worker 的产物冲突。");
    warn("为避免覆盖已有内容，本次跳过 copy 与 settings 改写；请人工确认 client-patched/app 后再运行本脚本。");
    writeReadme();
    process.exit(0);
  }
  if (force) {
    if (dryRun) {
      log("[dry-run] --force：将备份现有 client-patched/app 并从原始 app 重新复制");
    } else {
      const stamp = new Date().toISOString().replace(/[-:T]/g, "").replace(/\..*$/, "");
      const backupRoot = path.join(PATCH_DIR, "backup");
      fs.mkdirSync(backupRoot, { recursive: true });
      let backupDir = path.join(backupRoot, `app-${stamp}`);
      let n = 1;
      while (fs.existsSync(backupDir)) backupDir = path.join(backupRoot, `app-${stamp}-${n++}`);
      fs.renameSync(TARGET_APP, backupDir);
      log(`已备份现有 app -> ${backupDir}`);
      fs.cpSync(SRC_APP, TARGET_APP, { recursive: true });
      log(`已重新复制 指尖像素城/app -> ${TARGET_APP}`);
      patchSettingsFile(TARGET_SETTINGS);
    }
  } else {
    log("client-patched/app 已存在：不覆盖现有内容（保留 runtime-spike 等的产物），只更新 settings 补丁。");
    patchSettingsFile(TARGET_SETTINGS);
  }
} else {
  if (dryRun) {
    log(`[dry-run] 将复制 ${SRC_APP} -> ${TARGET_APP} 并改写 settings.server`);
  } else {
    fs.cpSync(SRC_APP, TARGET_APP, { recursive: true });
    log(`已复制 指尖像素城/app -> ${TARGET_APP}`);
    patchSettingsFile(TARGET_SETTINGS);
  }
}

writeReadme();
log("完成。原始镜像 指尖像素城/** 未改动。");
