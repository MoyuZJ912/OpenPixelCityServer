// verifier-1 独立 HTTP 复核（静态/业务/安全）。
// 用法：node test-http.mjs --http 18388 --ws 19301 [--out out/http.json]
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import crypto from "node:crypto";

const arg = (k, d) => {
  const i = process.argv.indexOf("--" + k);
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const BASE = new URL("../../..", import.meta.url).pathname.replace(/\/$/, "");
const SRC = process.env.XK_ROOT || path.resolve(BASE, "..");
const HTTP = Number(arg("http", "18388"));
const WS = Number(arg("ws", "19301"));
const HOST = "127.0.0.1";
const ORIGIN = `http://${HOST}:${HTTP}`;
const SERI_KEY = "t63m28VK1kypccnnD43qwYb2m";
const results = [];
const evidence = {};
const md5 = (s) => crypto.createHash("md5").update(s, "utf8").digest("hex");
const at = new Date().toISOString();

function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail: String(detail).slice(0, 700) });
  console.log(ok ? "PASS" : "FAIL", name, String(detail).slice(0, 300));
}
function saveOut() {
  const file = arg("out", "");
  if (file) fs.writeFileSync(file, JSON.stringify({ at, results, evidence }, null, 2));
  const failed = results.filter((r) => !r.ok);
  console.log(`\n${failed.length ? "FAILED" : "ALL_OK"} ${results.length - failed.length}/${results.length}`);
  if (failed.length) {
    for (const f of failed) console.log("FAILED:", f.name, "|", f.detail);
    process.exitCode = 1;
  }
}
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

async function getJson(url, opts) {
  const r = await fetch(url, opts);
  let text = "";
  try { text = await r.text(); } catch {}
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return { status: r.status, headers: r.headers, text, json };
}

// 原始路径请求（不让 fetch 归一化 ..）
function rawRequest(method, rawPath, { headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: HOST, port: HTTP, method, path: rawPath, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    req.on("error", reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

async function run() {
  // ---------- 1. ver.json 逐字节 ----------
  {
    const local = fs.readFileSync(path.join(SRC, "server_root", "ver.json"));
    const r = await fetch(`${ORIGIN}/formal/bilibili/ver.json`);
    const body = Buffer.from(await r.arrayBuffer());
    evidence.verSha256 = sha(body);
    check("ver.json HTTP 200 且逐字节等于 server_root/ver.json", r.status === 200 && body.equals(local), `status=${r.status} len=${body.length} localLen=${local.length} sha=${sha(body)}`);
    let vj = null;
    try { vj = JSON.parse(body.toString("utf8")); } catch {}
    check(
      "ver.json 内容保持 chkVer=\"\"（未误改 1.3.46）",
      !!vj && vj.chkVer === "" && vj.lgpri === 1 && vj.tasteVer === "",
      body.toString("utf8"),
    );
    check("ver.json 与 server_root/ver.json 逐字节一致", body.equals(local), `sha=${sha(body)} localSha=${sha(local)}`);
    check("ver.json Content-Type=application/json", /application\/json/.test(r.headers.get("content-type") || ""), r.headers.get("content-type"));
  }

  // ---------- 2. 197 个 config ----------
  {
    const dir = path.join(SRC, "server_root", "config");
    const names = fs.readdirSync(dir).filter((f) => f.endsWith(".bin")).sort();
    check("server_root/config 本地 .bin 数量=197", names.length === 197, `count=${names.length}`);
    let ok = 0;
    const bad = [];
    let cursor = 0;
    async function worker() {
      for (;;) {
        const i = cursor++;
        if (i >= names.length) return;
        const name = names[i];
        const local = fs.readFileSync(path.join(dir, name));
        const r = await fetch(`${ORIGIN}/formal/bilibili/config/${name}?v=${i}`);
        const body = Buffer.from(await r.arrayBuffer());
        const ct = r.headers.get("content-type") || "";
        if (r.status === 200 && body.equals(local) && /application\/octet-stream/.test(ct)) ok++;
        else bad.push({ name, status: r.status, len: body.length, localLen: local.length, ct });
      }
    }
    await Promise.all(Array.from({ length: 8 }, worker));
    check("197/197 config 全部 200、逐字节一致、Content-Type=application/octet-stream", ok === 197, `ok=${ok} bad=${JSON.stringify(bad.slice(0, 5))}`);
    evidence.configCount = { total: names.length, ok };
  }

  // ---------- 3. remote 抽样 ----------
  {
    const remoteRoot = path.join(SRC, "remote");
    const files = fs.readdirSync(remoteRoot, { recursive: true, withFileTypes: true })
      .filter((d) => d.isFile())
      .map((d) => path.relative(remoteRoot, path.join(d.parentPath || d.path || "", d.name)));
    evidence.remoteFileCount = files.length;
    const wantExts = [".png", ".jpg", ".jpeg", ".mp3", ".astc", ".atlas", ".ttf", ".json", ".bin", ".webp"];
    const picks = new Map();
    for (const ext of wantExts) {
      const f = files.filter((x) => x.toLowerCase().endsWith(ext)).sort()[0];
      if (f) picks.set(ext, f);
    }
    // 固定几个 config.json
    for (const f of ["main/config.71f58.json", "xklcres/config.9380b.json", "xkstres/config.825e5.json", "xkedit/config.44f05.json", "bcpzdir/config.00a64.json"]) {
      if (files.includes(f)) picks.set("cfg:" + f, f);
    }
    const MIME = {
      ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".mp3": "audio/mpeg",
      ".astc": "application/octet-stream", ".atlas": "text/plain", ".ttf": "font/ttf",
      ".json": "application/json", ".bin": "application/octet-stream", ".webp": "image/webp",
    };
    let ok = 0;
    let total = 0;
    const bad = [];
    for (const [key, rel] of picks) {
      total++;
      const local = fs.readFileSync(path.join(remoteRoot, rel));
      const r = await fetch(`${ORIGIN}/formal/bilibili/remote/${rel.split(path.sep).join("/")}`);
      const body = Buffer.from(await r.arrayBuffer());
      const ct = (r.headers.get("content-type") || "").split(";")[0];
      const ext = path.extname(rel).toLowerCase();
      const expectCt = MIME[ext];
      if (r.status === 200 && body.equals(local) && (!expectCt || ct === expectCt)) ok++;
      else bad.push({ rel, status: r.status, len: body.length, localLen: local.length, ct, expectCt });
    }
    check("remote 抽样逐字节一致 + mime 正确", ok === total && total > 0, `ok=${ok}/${total} bad=${JSON.stringify(bad.slice(0, 5))}`);
    evidence.remoteSamples = { total, ok };
    // 两外约定静态文件
    const code = await fetch(`${ORIGIN}/formal/bilibili/xkbilibilicode.jpg`);
    const codeLocal = fs.readFileSync(path.join(SRC, "server_root", "xkbilibilicode.jpg"));
    const codeBody = Buffer.from(await code.arrayBuffer());
    check("xkbilibilicode.jpg 200、逐字节一致、image/jpeg", code.status === 200 && codeBody.equals(codeLocal) && /image\/jpeg/.test(code.headers.get("content-type") || ""), `status=${code.status} len=${codeBody.length}`);
    const club = await fetch(`${ORIGIN}/formal/newwxxk/xkclubimg.png`);
    const clubLocal = fs.readFileSync(path.join(SRC, "external", "cdn-dhxk.akbing.com", "formal", "newwxxk", "xkclubimg.png"));
    const clubBody = Buffer.from(await club.arrayBuffer());
    check("xkclubimg.png 200、逐字节一致、image/png", club.status === 200 && clubBody.equals(clubLocal) && /image\/png/.test(club.headers.get("content-type") || ""), `status=${club.status} len=${clubBody.length}`);
  }

  // ---------- 4. serversV15 ----------
  const channel = "1023513_823";
  {
    const dt = Date.now();
    const body = { channel, account: "100001", ext: "", date_time: dt, sign: md5(channel + String(dt) + "100001" + SERI_KEY), tdchannel: 0 };
    const r = await getJson(`${ORIGIN}/serversV15?=${dt}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    });
    evidence.serversV15 = r.json;
    const d = r.json?.data;
    check("serversV15 签名正确返回 200 + data", r.status === 200 && !!d, `status=${r.status}`);
    check("serversV15 wss=false、wh=0、pld=[]、ms={}", d?.wss === false && d?.wh === 0 && Array.isArray(d?.pld) && d?.pld.length === 0 && d?.ms && typeof d.ms === "object" && Object.keys(d.ms).length === 0, JSON.stringify(d));
    const ds0 = d?.ds?.[0];
    check(
      "serversV15 ds[0]: pf=channel, sid=1, h=127.0.0.1, port=WS, state=0, isWss=false",
      !!ds0 && ds0.pf === channel && ds0.sid === 1 && ds0.h === "127.0.0.1" && ds0.port === WS && ds0.state === 0 && ds0.isWss === false && typeof ds0.sn === "string",
      JSON.stringify(ds0),
    );
    // bc1fgetSerTag 变体
    const dt2 = Date.now();
    const body2 = { channel, account: "100001", ext: "", date_time: dt2, sign: md5(channel + String(dt2) + "100001" + SERI_KEY), ms_id: 0, p: 1, pf: channel, tdchannel: 0 };
    const r2 = await getJson(`${ORIGIN}/serversV15?=${dt2}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body2) });
    check("serversV15 bc1fgetSerTag 变体（多字段）签名仍通过", r2.status === 200 && r2.json?.data?.ds?.[0]?.port === WS, `status=${r2.status}`);
    // 签名错误
    const bad = { ...body, sign: "0".repeat(32) };
    const r3 = await getJson(`${ORIGIN}/serversV15?=${dt}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(bad) });
    check("serversV15 签名错误 → 400 JSON", r3.status === 400 && r3.json && typeof r3.json.error === "string", `status=${r3.status} body=${r3.text.slice(0, 120)}`);
    // 缺字段
    const r4 = await getJson(`${ORIGIN}/serversV15`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ channel, account: "", date_time: dt, sign: "a".repeat(32) }) });
    check("serversV15 缺字段/空 account → 400", r4.status === 400 && !!r4.json?.error, `status=${r4.status} body=${r4.text.slice(0, 120)}`);
    // 方法
    const r5 = await getJson(`${ORIGIN}/serversV15`);
    check("GET /serversV15 → 405 + Allow", r5.status === 405, `status=${r5.status}`);
  }

  // ---------- 5. notices ----------
  {
    const dt = Date.now();
    const body = { date_time: dt, channel, lang: "cn", account: "100001", sid: 1, pf: channel, sign: md5(channel + String(dt) + "100001" + SERI_KEY) };
    const r = await getJson(`${ORIGIN}/notices?=${dt}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    check("notices 签名正确 → 200 {data:[]}", r.status === 200 && Array.isArray(r.json?.data) && r.json.data.length === 0, `status=${r.status} body=${r.text.slice(0, 120)}`);
    const r2 = await getJson(`${ORIGIN}/notices?=${dt}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ ...body, sign: "f".repeat(32) }) });
    check("notices 签名错误 → 400 JSON", r2.status === 400 && typeof r2.json?.error === "string", `status=${r2.status}`);
  }

  // ---------- 6. ip/addr ----------
  {
    const dt = Date.now();
    const sign = md5(String(dt) + SERI_KEY);
    const r = await getJson(`${ORIGIN}/ip/addr?date_time=${dt}&sign=${sign}`);
    const d = r.json?.data;
    check("ip/addr 有效签名 → 200 data{city_name,region_name,country_name}", r.status === 200 && !!d && typeof d.city_name === "string" && typeof d.region_name === "string" && typeof d.country_name === "string", `status=${r.status} body=${r.text.slice(0, 160)}`);
    const r2 = await getJson(`${ORIGIN}/ip/addr?date_time=${dt}&sign=${"0".repeat(32)}`);
    check("ip/addr 签名错误 → 400 JSON", r2.status === 400 && typeof r2.json?.error === "string", `status=${r2.status}`);
    const r3 = await getJson(`${ORIGIN}/ip/addr`);
    check("ip/addr 缺参数 → 400 JSON", r3.status === 400 && typeof r3.json?.error === "string", `status=${r3.status}`);
  }

  // ---------- 7. 错误/大 body ----------
  {
    const r1 = await getJson(`${ORIGIN}/serversV15`, { method: "POST", headers: { "content-type": "application/json" }, body: "{" });
    check("非法 JSON body → 400", r1.status === 400, `status=${r1.status} body=${r1.text.slice(0, 120)}`);
    const r2 = await getJson(`${ORIGIN}/serversV15`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify([1, 2, 3]) });
    check("JSON 顶层数组 → 400", r2.status === 400, `status=${r2.status}`);
    const big = JSON.stringify({ channel, account: "1", date_time: 1, sign: "0".repeat(32), pad: "x".repeat(70 * 1024) });
    const r3 = await getJson(`${ORIGIN}/serversV15`, { method: "POST", headers: { "content-type": "application/json" }, body: big });
    check("超大 body(>64KiB) → 413", r3.status === 413, `status=${r3.status} body=${r3.text.slice(0, 120)}`);
    // chunked（无 content-length）
    const chunked = await new Promise((resolve) => {
      const req = http.request({ host: HOST, port: HTTP, method: "POST", path: "/serversV15", headers: { "content-type": "application/json", "transfer-encoding": "chunked" } }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString() }));
      });
      req.on("error", (e) => resolve({ status: -1, body: String(e) }));
      req.write(Buffer.alloc(70 * 1024, "x"));
      req.end();
    });
    check("分块传输超大 body → 413", chunked.status === 413, JSON.stringify(chunked).slice(0, 160));
  }

  // ---------- 8. 路径穿越 ----------
  {
    const cases = [
      ["/formal/bilibili/config/..%2f..%2f..%2fetc%2fpasswd", [400]],
      ["/formal/bilibili/config/%2e%2e%2fver.json", [400]],
      ["/formal/bilibili/config/foo.bin%5c..%5c..%5cver.json", [400]],
      ["/formal/bilibili/config/%00x.bin", [400]],
      ["/formal/bilibili/remote/..%2f..%2fapp%2findex.html", [400]],
      ["/formal/bilibili/remote/..%2f..%2f..%2fHIVE-HANDOFF.md", [400]],
      ["/xk/..%2f..%2fHIVE-HANDOFF.md", [400]],
      ["/xk/%2e%2e/%2e%2e/server_root/ver.json", [400]],
      ["/formal/bilibili/config/..%252fver.json", [404, 400]],
      ["/formal/bilibili/remote/../../server_root/ver.json", [400]],
    ];
    let ok = 0;
    const bad = [];
    for (const [p, allowed] of cases) {
      const r = await rawRequest("GET", p);
      const text = r.body.toString("utf8");
      const leaked = text.includes("chkVer") || text.includes("HIVE-HANDOFF") || text.includes("root:");
      if (allowed.includes(r.status) && !leaked) ok++;
      else bad.push({ p, status: r.status, leaked, head: text.slice(0, 60) });
    }
    check("路径穿越/编码绕过全部拒绝（400/404，无文件泄漏）", ok === cases.length, `ok=${ok}/${cases.length} bad=${JSON.stringify(bad.slice(0, 4))}`);
    // 畸形 %
    const r = await rawRequest("GET", "/formal/bilibili/ver.json%ZZ");
    check("畸形 URL 编码 → 400", r.status === 400, `status=${r.status}`);
  }

  // ---------- 9. CORS / OPTIONS / HEAD ----------
  {
    const opt = await fetch(`${ORIGIN}/serversV15`, { method: "OPTIONS", headers: { Origin: "http://example.test", "Access-Control-Request-Method": "POST", "Access-Control-Request-Headers": "content-type" } });
    check("OPTIONS /serversV15 → 204", opt.status === 204, `status=${opt.status}`);
    check("CORS: Access-Control-Allow-Origin=*", opt.headers.get("access-control-allow-origin") === "*", opt.headers.get("access-control-allow-origin"));
    const allow = (opt.headers.get("access-control-allow-methods") || "");
    check("CORS: Allow-Methods 含 GET/POST/OPTIONS", ["GET", "POST", "OPTIONS"].every((m) => allow.includes(m)), allow);
    check("CORS: Allow-Headers 含 Content-Type", /content-type/i.test(opt.headers.get("access-control-allow-headers") || ""), opt.headers.get("access-control-allow-headers") || "");
    const g = await fetch(`${ORIGIN}/health`);
    check("CORS: 普通 GET 响应带 ACAO=*", g.headers.get("access-control-allow-origin") === "*", g.headers.get("access-control-allow-origin"));
    const head = await fetch(`${ORIGIN}/formal/bilibili/ver.json`, { method: "HEAD" });
    const hb = await head.arrayBuffer();
    check("HEAD /formal/bilibili/ver.json → 200、空 body、Content-Length=42", head.status === 200 && hb.byteLength === 0 && head.headers.get("content-length") === "42", `status=${head.status} len=${hb.byteLength} cl=${head.headers.get("content-length")}`);
  }

  // ---------- 10. /xk 静态（可选映射）与 404/health ----------
  {
    const health = await getJson(`${ORIGIN}/health`);
    evidence.health = health.json;
    check("/health → 200 {ok:true, http, wsPort}", health.status === 200 && health.json?.ok === true && health.json?.http === HTTP && health.json?.wsPort === WS, JSON.stringify(health.json));
    const gameLocal = fs.readFileSync(path.join(SRC, "app", "game.json"));
    const g = await fetch(`${ORIGIN}/xk/game.json`);
    const gb = Buffer.from(await g.arrayBuffer());
    check("/xk/game.json 200 且逐字节等于 app/game.json", g.status === 200 && gb.equals(gameLocal), `status=${g.status} len=${gb.length}`);
    const nf = await getJson(`${ORIGIN}/does-not-exist`);
    check("未知路径 → 404 JSON", nf.status === 404 && typeof nf.json?.error === "string", `status=${nf.status}`);
    const root = await getJson(`${ORIGIN}/`);
    check("/ → 200 JSON 服务说明", root.status === 200 && root.json?.ok === true, `status=${root.status}`);
    const ph = await getJson(`${ORIGIN}/health`, { method: "POST" });
    check("POST /health → 405", ph.status === 405, `status=${ph.status}`);
  }
}

await run().catch((e) => {
  check("HTTP 测试异常", false, e.stack || e.message);
  process.exitCode = 1;
});
saveOut();
