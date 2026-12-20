// DSH 独立协议覆盖提取：从客户端 bundle 提取所有 bc1ToSer / bc1jhMes 引用并尝试解析 id。
// 用法：node coverage_src.mjs [--json out.json]
import fs from "node:fs";
const SRC = process.env.XK_ROOT || new URL("../../..", import.meta.url).pathname.replace(/\/$/, "");
const bundle = fs.readFileSync(`${SRC}/app/src/bundle-scripts/main/index.71f58.js`, "utf8");
const proto = JSON.parse(fs.readFileSync(`${SRC}/_meta/xkpro.decoded.json`, "utf8"));

// 1) find enum modules: chunks:///_virtual/*const*.ts that assign c.<name>="eNNN"
const modRe = /System\.register\("chunks:\/\/\/_virtual\/([^"]+)",\[[^\]]*\],\(function\(c\)\{"use strict";var ([^;]*);return\{setters:\[[^\]]*\],execute:function\(\)\{c\("([^"]+)",void 0\),c\._RF\.push\(\{\},"[^"]+","[^"]+",void 0\),function\(c\)\{var ([^;]*);/g;
const enums = new Map(); // moduleName -> Map(constName -> "eNNN")
let m;
while ((m = modRe.exec(bundle))) {
  const [, modName, , exportName, enumVars] = m;
  // find body up to matching "c.<exportName>=...}" pattern end: search next `}(` pattern
  const bodyStart = m.index + m[0].length;
  const bodyEnd = bundle.indexOf(")}(", bodyStart);
  const body = bundle.slice(bodyStart, bodyEnd);
  const map = new Map();
  const re2 = /c\.([A-Za-z0-9_]+)="(e\d+)"/g;
  let mm;
  while ((mm = re2.exec(body))) map.set(mm[1], mm[2]);
  const re3 = /([A-Za-z0-9_]+)\.([A-Za-z0-9_]+)="([^"]+)"/g;
  while ((mm = re3.exec(body))) if (/^\d+$/.test(mm[3])) map.set(`${mm[1]}.${mm[2]}`, mm[3]);
  enums.set(modName, { exportName, map, enumVars });
}
console.log("enum modules:", enums.size);
for (const [k, v] of enums) console.log(" ", k, "export", v.exportName, "entries", v.map.size);

// 2) module dependency map: module -> setters var -> imported module
// Parse each System.register block: module name, dependency list, then setters: [fallback...]
const modules = [];
const regRe = /System\.register\("chunks:\/\/\/_virtual\/([^"]+)",\[([^\]]*)\],/g;
while ((m = regRe.exec(bundle))) modules.push({ name: m[1], deps: m[2].split(",").map(s => s.trim().replace(/^"|"$/g, "")), start: m.index });
for (let i = 0; i < modules.length; i++) modules[i].end = i + 1 < modules.length ? modules[i + 1].start : bundle.length;
// in each module, find dependency index for enum modules via "./xxx.ts" and local setters var names
// The setters array has one function per dependency; function(e){X=e.Y} or function(e){X=e} or (function(e){X=e.d,...})
const depPatternMap = new Map(); // moduleName -> Map(localVar -> (enumModule, constName))
for (const mod of modules) {
  if (!mod.deps.some(d => enums.has(d.replace("./", "").replace(".ts", "")))) continue;
  // Determine setter variable per dependency: scan the text near the start of the module for `function(c){` blocks... complex; simpler: map dep module's exportName -> setter var from "]=function(" patterns is unreliable.
  // Instead: find occurrence of `var <v> = c("<exportName>")` where exportName is the enum module export? The enum module exports via c("exportName", void 0) but consumers get it via setters: `function(c){X=c.ExportName}` — find `function(e){([A-Za-z0-9_]+)=e\.(<ExportName>)}`? In our examples it's `function(e){b=e.BC1CN_VER}` and `function(c){f=c.bc1cn...}`? Let's inspect.
}
// fallback: can't fully resolve -> report what we can
