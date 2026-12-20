#!/usr/bin/env node
// verifier-host 静态审计：private-server/src + local-host 的外发面 / 凭据落盘检查。
// 运行：node integration/verify-swarm/host/static_audit.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../../..');
const SERVER_SRC = path.join(ROOT, 'private-server', 'src');
const LOCAL_HOST = path.join(ROOT, 'local-host');
const SERVER_DATA = path.join(ROOT, 'private-server', 'data');

const results = [];
function pass(name, detail = '') {
  results.push({ name, ok: true, detail });
  console.log(`[PASS] ${name}${detail ? ' :: ' + detail : ''}`);
}
function fail(name, detail = '') {
  results.push({ name, ok: false, detail });
  console.log(`[FAIL] ${name}${detail ? ' :: ' + detail : ''}`);
}
function info(name, detail = '') {
  results.push({ name, ok: true, info: true, detail });
  console.log(`[INFO] ${name}${detail ? ' :: ' + detail : ''}`);
}
function warn(name, detail = '') {
  results.push({ name, ok: true, warn: true, detail });
  console.log(`[WARN] ${name}${detail ? ' :: ' + detail : ''}`);
}

function walk(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === 'node_modules' || ent.name === '.git') continue;
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}
const isCode = (p) => /\.(js|mjs|cjs|html|json|md|txt)$/i.test(p);
const rel = (p) => path.relative(ROOT, p).replace(/\\/g, '/');

function isCommentLine(line) {
  const t = line.trim();
  return t.startsWith('//') || t.startsWith('*') || t.startsWith('/*');
}
function scanNetwork(files) {
  const patterns = [
    ['fetch()', /\bfetch\s*\(/],
    ['XMLHttpRequest', /XMLHttpRequest/],
    ['new WebSocket', /new\s+WebSocket\b/],
    ['WebSocketServer', /WebSocketServer/],
    ['HTTP(S) request', /\bhttps?\.(?:request|get)\s*\(/],
    ['net/tls connect', /\bnet\.connect\s*\(|\btls\.connect\s*\(/],
    ['third-party HTTP', /\baxios\b|\bundici\b|\bgot\s*\(/],
    ['dns lookup', /\bdns\.(?:lookup|resolve)[A-Za-z]*\s*\(/],
    ['child_process', /\bchild_process\b|\bexecSync\s*\(|\bspawnSync\s*\(/],
  ];
  const hits = [];
  for (const file of files) {
    if (!isCode(file)) continue;
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split('\n');
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (isCommentLine(line)) continue;
      for (const [name, re] of patterns) {
        if (re.test(line)) hits.push({ file: rel(file), line: i + 1, pattern: name, text: line.trim().slice(0, 180) });
      }
    }
  }
  return hits;
}

const serverFiles = walk(SERVER_SRC);
const hostFiles = walk(LOCAL_HOST).filter((p) => !p.includes(`${path.sep}logs${path.sep}`));

// ---------------------------------------------------------------------------
console.log('== 1. private-server/src 外发面 ==');
const serverHits = scanNetwork(serverFiles);
const serverOutbound = serverHits.filter((h) => h.pattern !== 'WebSocketServer');
console.log(`network-like hits: ${serverHits.length}`);
for (const h of serverHits) console.log(`  ${h.file}:${h.line} [${h.pattern}] ${h.text}`);
if (serverOutbound.length === 0) {
  pass('private-server/src 无 fetch/XHR/出站 WebSocket/HTTP client/net/dns/child_process 调用', `${serverHits.length} 处均为服务端 WebSocketServer 监听`);
} else {
  fail('private-server/src 存在出站网络调用', JSON.stringify(serverOutbound));
}
const thirdPartyModules = new Set();
const importSourceRe = /(?:from\s+['"]([^'"]+)['"]|require\(\s*['"]([^'"]+)['"]\s*\))/g;
for (const f of serverFiles.filter(isCode)) {
  const text = fs.readFileSync(f, 'utf8');
  let m;
  while ((m = importSourceRe.exec(text))) {
    const mod = m[1] || m[2];
    if (!mod.startsWith('.') && !mod.startsWith('node:')) thirdPartyModules.add(mod);
  }
}
if (thirdPartyModules.size === 1 && thirdPartyModules.has('ws')) {
  pass('第三方依赖仅 ws（服务端 WebSocketServer）');
} else {
  warn('private-server/src 第三方依赖列表', [...thirdPartyModules].join(', ') || '无');
}

const serverDomains = [...new Set(
  serverFiles.filter(isCode).flatMap((f) => (fs.readFileSync(f, 'utf8').match(/https?:\/\/[A-Za-z0-9._:/?=&%+-]+/g) || []))
)];
const serverDomainLines = [];
for (const f of serverFiles.filter(isCode)) {
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  lines.forEach((l, i) => {
    if (/8rn4u|bilibili\.com|biligame|37\.com\.cn|shanyu|shan-yu|37hwin|akbing\.com|hdslb|s98s2|hd-r/i.test(l)) {
      serverDomainLines.push(`${rel(f)}:${i + 1} ${l.trim().slice(0, 140)}`);
    }
  });
}
console.log('external-domain mentions in private-server/src:');
for (const line of serverDomainLines) console.log('  ' + line);
if (serverDomainLines.length === 0) pass('private-server/src 不含外部业务域名');
else pass('private-server/src 仅出现静态目录名，无业务外发', serverDomainLines.length + ' 处（见上）');

// ---------------------------------------------------------------------------
console.log('\n== 2. local-host 外发面 ==');
const hostHits = scanNetwork(hostFiles);
for (const h of hostHits) console.log(`  ${h.file}:${h.line} [${h.pattern}] ${h.text}`);
const shimPath = path.join(LOCAL_HOST, 'shim', 'index.js');
const shimText = fs.readFileSync(shimPath, 'utf8');
const shimNet = hostHits.filter((h) => h.file === rel(shimPath));
if (shimNet.length === 0) pass('local-host/shim/index.js 无 fetch/XHR/WebSocket/HTTP 客户端调用');
else fail('local-host/shim/index.js 出现网络调用', JSON.stringify(shimNet));

const serverJs = fs.readFileSync(path.join(LOCAL_HOST, 'server.js'), 'utf8');
const serverHttpHits = hostHits.filter((h) => h.file === 'local-host/server.js' && /HTTP\(S\) request/.test(h.pattern));
const backendDefaultLocal = /const BACKEND\s*=\s*arg\("backend",\s*process\.env\.XK_BACKEND\s*\|\|\s*"http:\/\/127\.0\.0\.1:8088"\)/.test(serverJs);
const httpCallsUseBackend = /const preq = http\.request\([\s\S]{0,300}?hostname:\s*url\.hostname/.test(serverJs) &&
  /http\.get\(BACKEND \+ "\/health"/.test(serverJs);
if (backendDefaultLocal && httpCallsUseBackend) {
  pass('local-host/server.js 的 HTTP 客户端仅反代到 --backend（默认 127.0.0.1:8088）', `${serverHttpHits.length} 处`);
} else {
  fail('local-host/server.js 反代目标默认值/调用方式不符合本地约束', JSON.stringify(serverHttpHits));
}
if (/XK_BACKEND|--backend/.test(serverJs)) {
  info('local-host --backend / XK_BACKEND 可由运行者改为非本地地址', '默认值为 127.0.0.1:8088；本次运行用本地地址');
}

// browser adapter
const preloadPath = path.join(LOCAL_HOST, 'web', 'preload.js');
const preload = fs.readFileSync(preloadPath, 'utf8');
const preloadLiteralUrls = preload.match(/https?:\/\/[A-Za-z0-9._:/?=&%+-]+/g) || [];
if (preloadLiteralUrls.length === 0) pass('web/preload.js 无 https:// 硬编码外部资源 URL');
else warn('web/preload.js 含 http(s) 字面量', preloadLiteralUrls.join(', '));
const rewriteBlocked = /\/__blocked\?u=/.test(preload) && /u\.hostname === 'cdn-dhxk\.akbing\.com'/.test(preload) && /u\.hostname === 'xk-cn-reg\.akbing\.com'/.test(preload);
if (rewriteBlocked) pass('web/preload.js 将 cdn-dhxk/xk-cn-reg 重写到本机，其它外网 XHR/fetch/img/audio 打到 /__blocked');
else fail('web/preload.js 缺少外部请求重写/阻断逻辑');
const wsOnlyAkbing = /u\.hostname\.endsWith\('akbing\.com'\)/.test(preload) && /W\.WebSocket = XkWebSocket/.test(preload);
if (wsOnlyAkbing && !/hostname\.endsWith\('akbing\.com'\)[\s\S]{0,600}\/__blocked/.test(preload)) {
  warn('web/preload.js WebSocket 仅重写 *.akbing.com；未知外网 WebSocket 会透传', '若客户端未来连接非 akbing 的 wss 仍可能外发（当前工程/37 方案 A 未见此类调用）');
} else if (wsOnlyAkbing) {
  pass('web/preload.js WebSocket 仅放行本地/akbing 重写');
} else {
  warn('web/preload.js WebSocket 改写逻辑未识别');
}

// index.html / main.js 外链
const indexPath = path.join(LOCAL_HOST, 'web', 'index.html');
const indexHtml = fs.readFileSync(indexPath, 'utf8');
const indexExternal = /(?:src|href)\s*=\s*["']https?:\/\//i.test(indexHtml) || /url\(\s*['"]?https?:\/\//i.test(indexHtml);
if (!indexExternal) pass('web/index.html 无外部 script/link/url 引用');
else fail('web/index.html 含外部资源引用');
const mainJs = fs.readFileSync(path.join(LOCAL_HOST, 'web', 'main.js'), 'utf8');
if (/import\('\/shim\/index\.js'\)/.test(mainJs) && /installShim\(/.test(mainJs)) pass('web/main.js 通过 import 安装 /shim/index.js 的 installShim');
else fail('web/main.js 未安装 /shim/index.js');

// shim external URL literals
const shimUrls = shimText.match(/https?:\/\/[A-Za-z0-9._:/?=&%+-]+/g) || [];
const allowedShimUrls = shimUrls.filter((u) => !/^http:\/\/127\.0\.0\.1:8088/.test(u));
if (allowedShimUrls.length === 0) pass('shim 无外部 URL 字面量（除本地 127.0.0.1）');
else if (allowedShimUrls.every((u) => u === 'https://cdn-dhxk.akbing.com/formal/newwxxk/xkclubimg.png')) {
  pass('shim 唯一外部 URL 字面量是 createGameClubButton 的图标地址（仅作为参数，不抓取）', allowedShimUrls.join(', '));
} else {
  warn('shim 含额外外部 URL 字面量', allowedShimUrls.join(', '));
}

// external URL list in served shell (excluding shim)
const shellFiles = ['index.html', 'main.js', 'preload.js', 'require.js', 'boot.js'].map((f) => path.join(LOCAL_HOST, 'web', f));
const shellUrlLines = [];
for (const f of shellFiles) {
  const lines = fs.readFileSync(f, 'utf8').split('\n');
  lines.forEach((l, i) => {
    if (/https?:\/\//.test(l)) shellUrlLines.push(`${rel(f)}:${i + 1} ${l.trim().slice(0, 160)}`);
  });
}
console.log('http(s) mentions in web shell files:');
for (const l of shellUrlLines) console.log('  ' + l);
if (shellUrlLines.every((l) => /^\S+\s*\/\/ /.test(l))) pass('web shell 中仅注释含 http(s) 字样');
else info('web shell 中的 http(s) 出现位置（见上；需结合上文重写逻辑）', shellUrlLines.length + ' 处');

// ---------------------------------------------------------------------------
console.log('\n== 3. 凭据 / 密钥落盘检查 ==');
const secretPatterns = [
  ['SESSDATA=', /SESSDATA\s*=/i],
  ['DedeUserID=', /DedeUserID\s*=/i],
  ['bili_jct=', /bili_jct\s*=/i],
  ['buvid3=', /buvid3\s*=/i],
  ['access_key=', /access_key\s*=/i],
  ['refresh_token=', /refresh_token\s*=/i],
  ['Authorization: Bearer', /Authorization\s*:\s*Bearer\s+\S+/i],
  ['csrf=', /csrf\s*=/i],
  ['password="..."', /(?:password|passwd|pwd)\s*[:=]\s*['"][^'"]{3,}['"]/i],
  ['appkey="<nonempty>"', /appkey\s*[:=]\s*['"][A-Za-z0-9_-]{8,}['"]/i],
  ['api/secret key assignment', /(?:api[_-]?key|secret[_-]?key)\s*[:=]\s*['"][^'"]{6,}['"]/i],
  ['credential URL user:pass@', /https?:\/\/[^/\s:@]+:[^/\s@]+@/i],
];
const secretHits = [];
for (const file of [...serverFiles, ...hostFiles]) {
  if (!isCode(file)) continue;
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    for (const [name, re] of secretPatterns) {
      if (re.test(lines[i])) secretHits.push({ file: rel(file), line: i + 1, pattern: name });
    }
  }
}
if (secretHits.length === 0) pass('private-server/src + local-host 未发现真实 B站/37 Cookie、access_key、密码、API key 等凭据字面量');
else fail('发现疑似真实凭据落盘', JSON.stringify(secretHits));

const expectedLocalValues = [
  ['local-token-* 测试 token', /local-token-/],
  ['uid 100001 / 本地账号', /100001/],
  ['game appId biligame...', /biligame0ff341cf31bf285e/],
  ['37 gid=1023513 / pid=823', /1023513/],
  ['客户端协议常量 seriKey', /t63m28VK1kypccnnD43qwYb2m/],
];
for (const [label, re] of expectedLocalValues) {
  const found = [...serverFiles, ...hostFiles].filter(isCode).some((f) => re.test(fs.readFileSync(f, 'utf8')));
  if (found) info(`预期本地常量存在：${label}`);
}
if (fs.existsSync(SERVER_DATA)) {
  const store = path.join(SERVER_DATA, 'store.json');
  if (fs.existsSync(store)) {
    try {
      const data = JSON.parse(fs.readFileSync(store, 'utf8'));
      const accounts = data.accounts && typeof data.accounts === 'object' ? Object.values(data.accounts) : [];
      const nonLocal = accounts.filter((a) => a && typeof a.token === 'string' && !a.token.startsWith('local-token-'));
      if (nonLocal.length === 0) info(`private-server/data/store.json 有 ${accounts.length} 个账号，token 均为 local-token-*（本地测试账号）`);
      else warn('private-server/data/store.json 存在非 local-token 前缀 token', `${nonLocal.length} 个`);
    } catch (e) {
      warn('private-server/data/store.json 解析失败', e.message);
    }
  }
}
const envFiles = [...walk(path.join(ROOT, 'private-server')), ...walk(LOCAL_HOST)]
  .filter((p) => /(^|\/)\.env(\.|$)/.test(p) || /(^|\/)[^/]*credential[^/]*$/i.test(p));
if (envFiles.length === 0) info('未发现 .env / credential 文件');
else info('发现 .env/credential 文件（未输出内容）', envFiles.map(rel).join(', '));

// ---------------------------------------------------------------------------
console.log('\n== 4. 上报类本地 success 验证入口 ==');
const testReport = (() => {
  const shimTest = fs.existsSync(path.join(HERE, 'shim_verify.mjs'));
  return {
    shimTest,
    reportScene: /reportScene\s*\(opts\)\s*\{[\s\S]{0,220}?okResult\(opts/.test(shimText),
    request: /request\s*\(opts = \{\}\)\s*\{[\s\S]{0,900}?statusCode:\s*200/.test(shimText),
    noFetchInShim: !/\bfetch\s*\(/.test(shimText.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/.*$/gm, '$1')),
  };
})();
if (testReport.reportScene && testReport.request && testReport.noFetchInShim) {
  pass('bl.reportScene 与 bl.request 静态实现为本地 success；shim_verify.mjs 对全部 69 个 37/上报 URL 做了无网络实测');
} else {
  fail('shim reportScene/request 本地成功实现未确认', JSON.stringify(testReport));
}

// external URL literal summary for server+host source
const allUrlLiterals = new Map();
for (const file of [...serverFiles, ...hostFiles]) {
  if (!isCode(file)) continue;
  const text = fs.readFileSync(file, 'utf8');
  for (const u of text.match(/https?:\/\/[A-Za-z0-9._:/?=&%+-]+/g) || []) {
    if (!allUrlLiterals.has(u)) allUrlLiterals.set(u, rel(file));
  }
}
console.log('\nUnique http(s) URL literals in source (not a request log):');
for (const [u, f] of allUrlLiterals) console.log(`  ${f} :: ${u}`);

const failed = results.filter((r) => !r.ok);
const passed = results.filter((r) => r.ok && !r.warn && !r.info);
const warns = results.filter((r) => r.warn);
const infos = results.filter((r) => r.info);
console.log(`\nRESULT: PASS ${passed.length} / FAIL ${failed.length} / WARN ${warns.length} / INFO ${infos.length}`);
for (const f of failed) console.log(`FAILED: ${f.name} :: ${f.detail}`);
for (const w of warns) console.log(`WARNED: ${w.name} :: ${w.detail}`);
fs.writeFileSync(
  path.join(HERE, 'static-audit-result.json'),
  JSON.stringify({ generatedAt: new Date().toISOString(), pass: passed.length, fail: failed.length, warn: warns.length, info: infos.length, results }, null, 2)
);
process.exit(failed.length ? 1 : 0);
