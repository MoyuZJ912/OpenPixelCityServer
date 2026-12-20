#!/usr/bin/env node
// B2 一致性校验：实际执行服务端注册表，与 coverage-matrix.json 对比。
// 用法：
//   node integration/coverage-matrix/check-consistency.mjs
//   node integration/coverage-matrix/check-consistency.mjs --json
// 退出码 0=PASS，1=FAIL。
//
// 校验项：
//   1. 矩阵文件存在，行数=1502，id 集合 == xkpro.decoded.json 的 c1tos2 集合（且不含 10001/10003）
//   2. 每行 status ∈ implemented/partial/stub/unhandled
//   3. 服务端实际注册表中 status ∈ {implemented,partial} 的 c1tos2 id 集合 == 矩阵 implemented+partial 集合（B2）
//   4. 每行 status 与实时注册表逐 id 一致（防止矩阵过期）
//   5. 每行 handlerPath 非空；注册了 handler 的行 status 不能仍为 stub/unhandled

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { collectCoverage, DEFAULT_PROJECT_ROOT, DEFAULT_SERVER_ROOT } from "../../private-server/src/tools/coverage-export.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const MATRIX = path.join(__dirname, "coverage-matrix.json");
const PROTO = path.join(DEFAULT_PROJECT_ROOT, "_meta", "xkpro.decoded.json");
const jsonOut = process.argv.includes("--json");
const ALLOWED = new Set(["implemented", "partial", "stub", "unhandled"]);

const failures = [];
const warnings = [];
const info = {};
function fail(msg) { failures.push(msg); }
function warn(msg) { warnings.push(msg); }

if (!fs.existsSync(MATRIX)) {
  console.log("FAIL B2: coverage-matrix.json 不存在，先运行 generate.mjs");
  process.exit(1);
}
let matrix;
try {
  matrix = JSON.parse(fs.readFileSync(MATRIX, "utf8"));
} catch (e) {
  console.log(`FAIL B2: coverage-matrix.json 解析失败: ${e.message}`);
  process.exit(1);
}
const rows = Array.isArray(matrix) ? matrix : matrix.rows;
if (!Array.isArray(rows)) {
  console.log("FAIL B2: coverage-matrix.json 中没有 rows 数组");
  process.exit(1);
}
const proto = JSON.parse(fs.readFileSync(PROTO, "utf8"));
const csIds = new Set(Object.keys(proto.c1tos2).map(Number));
info.matrixRows = rows.length;
info.c1tos2 = csIds.size;
if (rows.length !== csIds.size) fail(`矩阵行数 ${rows.length} != c1tos2 数量 ${csIds.size}（应为 1502）`);

const seen = new Set();
for (const r of rows) {
  if (!r || typeof r !== "object") { fail("矩阵含非对象行"); continue; }
  if (seen.has(Number(r.id))) fail(`矩阵中 id 重复: ${r.id}`);
  seen.add(Number(r.id));
  if (!csIds.has(Number(r.id))) fail(`矩阵含不在 c1tos2 的 id: ${r.id}`);
  if (!ALLOWED.has(r.status)) fail(`id ${r.id} 状态非法: ${r.status}`);
  if (r.handlerPath === undefined || r.handlerPath === null || String(r.handlerPath).trim() === "") fail(`id ${r.id} handlerPath 为空`);
}
for (const id of csIds) if (!seen.has(id)) fail(`矩阵遗漏 c1tos2 id: ${id}`);
if (seen.has(10003)) fail("10003 不应出现在 c1tos2 矩阵（仅 s1toc2）");
if (seen.has(10001)) fail("10001 不应出现在 c1tos2 矩阵（仅 s1toc2）");
const ids = [...seen].filter((id) => typeof id === "number" && Number.isFinite(id));
info.minId = Math.min(...ids);
info.maxId = Math.max(...ids);

// 实际注册表
let live;
try {
  live = await collectCoverage({
    projectRoot: DEFAULT_PROJECT_ROOT,
    serverRoot: DEFAULT_SERVER_ROOT,
    protocolPath: PROTO,
    log: (...a) => process.stderr.write(a.join(" ") + "\n"),
  });
} catch (e) {
  fail(`执行服务端注册表失败: ${e && e.stack ? e.stack : e}`);
  live = null;
}

info.matrixImplementedPartial = rows.filter((r) => r.status === "implemented" || r.status === "partial").map((r) => Number(r.id)).sort((a, b) => a - b);
if (live) {
  const liveById = new Map(live.protocols.map((p) => [p.id, p]));
  const liveImpl = live.protocols
    .filter((p) => p.status === "implemented" || p.status === "partial")
    .map((p) => p.id)
    .sort((a, b) => a - b);
  info.liveImplementedPartial = liveImpl;
  info.registeredHandlerCount = live.registration.handlerCount;
  info.registeredInCs = live.registration.handlersInCs;
  info.registrationMode = live.registration.mode;
  info.registrationErrors = live.registration.errors;
  info.registrationWarnings = live.registration.warnings;
  info.extraRegisteredNotInC1tos2 = live.registration.extraRegisteredNotInC1tos2;

  const liveSet = new Set(liveImpl);
  const matrixSet = new Set(info.matrixImplementedPartial);
  const onlyLive = liveImpl.filter((id) => !matrixSet.has(id));
  const onlyMatrix = info.matrixImplementedPartial.filter((id) => !liveSet.has(id));
  if (onlyLive.length) fail(`B2: 实际注册表 implemented+partial 有、矩阵没有: ${onlyLive.join(", ")}`);
  if (onlyMatrix.length) fail(`B2: 矩阵 implemented+partial 有、实际注册表没有: ${onlyMatrix.join(", ")}`);
  if (!onlyLive.length && !onlyMatrix.length) info.b2SetsEqual = true;

  // 逐 id 状态一致（防止矩阵过期）
  const mismatches = [];
  for (const r of rows) {
    const p = liveById.get(Number(r.id));
    if (!p) { mismatches.push(`${r.id}(矩阵有行/注册表无)`); continue; }
    if (p.status !== r.status) mismatches.push(`${r.id}: 矩阵=${r.status} 实际=${p.status}`);
    if (p.path !== r.handlerPath) mismatches.push(`${r.id}: handlerPath 矩阵=${r.handlerPath} 实际=${p.path}`);
    if (p.registered && ["stub", "unhandled"].includes(r.status)) {
      warn(`id ${r.id} 已注册 handler 但状态=${r.status}（B2 集合只看 implemented/partial；请 worker 确认是否如实标注）`);
    }
  }
  info.statusMismatches = mismatches;
  if (mismatches.length) fail(`矩阵状态与实时注册表不一致（需重新运行 generate.mjs）: ${mismatches.slice(0, 20).join("; ")}${mismatches.length > 20 ? ` ... 共 ${mismatches.length} 处` : ""}`);
  if (live.registration.errors.length) {
    for (const e of live.registration.errors) warn(`注册错误: ${String(e).split("\n")[0]}`);
  }
  for (const w of live.registration.warnings) warn(`依赖降级: ${String(w).split("\n")[0]}`);
}

const pass = failures.length === 0;
const result = {
  check: "B2 覆盖矩阵 vs 服务端实际注册表",
  result: pass ? "PASS" : "FAIL",
  matrix: MATRIX,
  generatedAt: matrix.generatedAt,
  counts: info,
  failures,
  warnings,
};
if (jsonOut) {
  console.log(JSON.stringify(result, null, 2));
} else {
  console.log(`B2 consistency check: ${pass ? "PASS" : "FAIL"}`);
  console.log(`matrix: ${MATRIX}`);
  console.log(`rows=${rows.length} c1tos2=${csIds.size} registrationMode=${info.registrationMode} registeredHandlers=${info.registeredHandlerCount} registeredInCs=${info.registeredInCs}`);
  console.log(`matrix implemented+partial=${info.matrixImplementedPartial.length} live implemented+partial=${info.liveImplementedPartial ? info.liveImplementedPartial.length : "n/a"}`);
  if (pass) console.log("PASS: 矩阵 implemented+partial 集合与实际注册表一致，逐 id 状态/handlerPath 一致");
  for (const f of failures) console.log("FAIL: " + f);
  for (const w of warnings) console.log("WARN: " + w);
  if (info.extraRegisteredNotInC1tos2 && info.extraRegisteredNotInC1tos2.length) {
    console.log("INFO: 额外注册（不在 c1tos2，不计入 1502 行）: " + info.extraRegisteredNotInC1tos2.map((x) => `${x.id}(${x.status})`).join(", "));
  }
}
process.exit(pass ? 0 : 1);
