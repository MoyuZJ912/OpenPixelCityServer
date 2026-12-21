// 零依赖 YAML 解析与服务端配置加载器（指尖像素城私服）。
//
// 导出：
//   parseYaml(text) -> plain JS object
//   loadServerConfig({ configPath, argv, env, serverRoot }) -> normalized config
//
// 说明：
//   - 不依赖第三方 YAML 包（package.json 仅依赖 ws）。
//   - dispatch.servers[].state 遵循客户端 SerState 枚举：0=正常，1=维护/关闭。
//   - 优先级：默认值 < YAML 文件 < 环境变量 < CLI 参数。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_SERVER_ROOT = path.resolve(__dirname, "..", "..");

export const VALID_MODES = Object.freeze(["all", "dispatch", "game"]);
export const VALID_AUTH_MODES = Object.freeze(["local", "token"]);
export const SERVER_STATE_NORMAL = 0;
export const SERVER_STATE_CLOSE = 1;

const UNSAFE_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function isPlainObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function setSafeProp(obj, key, value) {
  if (UNSAFE_KEYS.has(key)) {
    throw new Error(`YAML contains disallowed key "${key}"`);
  }
  obj[key] = value;
}

function stripInlineComment(line) {
  let quote = null;
  let escaped = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quote === '"') {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        quote = null;
      }
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        if (line[i + 1] === "'") {
          i++;
        } else {
          quote = null;
        }
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "#" && (i === 0 || line[i - 1] === " " || line[i - 1] === "\t")) {
      return line.slice(0, i);
    }
  }
  return line;
}

function parseDoubleQuoted(str, lineNo) {
  let out = "";
  let i = 1;
  while (i < str.length) {
    const ch = str[i];
    if (ch === '"') {
      const rest = str.slice(i + 1).trim();
      if (rest.length > 0) {
        throw new Error(`YAML line ${lineNo}: unexpected trailing characters after quoted string`);
      }
      return out;
    }
    if (ch === "\\") {
      i++;
      if (i >= str.length) {
        throw new Error(`YAML line ${lineNo}: unterminated escape sequence`);
      }
      const esc = str[i];
      if (esc === '"') out += '"';
      else if (esc === "\\") out += "\\";
      else if (esc === "/") out += "/";
      else if (esc === "n") out += "\n";
      else if (esc === "r") out += "\r";
      else if (esc === "t") out += "\t";
      else if (esc === "0") out += "\0";
      else if (esc === "b") out += "\b";
      else if (esc === "f") out += "\f";
      else if (esc === "u") {
        const hex = str.slice(i + 1, i + 5);
        if (!/^[0-9a-fA-F]{4}$/.test(hex)) {
          throw new Error(`YAML line ${lineNo}: invalid \\u escape sequence`);
        }
        out += String.fromCharCode(parseInt(hex, 16));
        i += 4;
      } else {
        throw new Error(`YAML line ${lineNo}: unsupported escape "\\${esc}"`);
      }
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  throw new Error(`YAML line ${lineNo}: unterminated double-quoted string`);
}

function parseSingleQuoted(str, lineNo) {
  let out = "";
  let i = 1;
  while (i < str.length) {
    const ch = str[i];
    if (ch === "'") {
      if (str[i + 1] === "'") {
        out += "'";
        i += 2;
        continue;
      }
      const rest = str.slice(i + 1).trim();
      if (rest.length > 0) {
        throw new Error(`YAML line ${lineNo}: unexpected trailing characters after quoted string`);
      }
      return out;
    }
    out += ch;
    i++;
  }
  throw new Error(`YAML line ${lineNo}: unterminated single-quoted string`);
}

function findMatchingFlowEnd(str, openIdx, openCh, closeCh, lineNo) {
  let depth = 0;
  let quote = null;
  let escaped = false;
  for (let i = openIdx; i < str.length; i++) {
    const ch = str[i];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        if (str[i + 1] === "'") i++;
        else quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === openCh) {
      depth++;
    } else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  throw new Error(`YAML line ${lineNo}: unterminated flow collection "${openCh}"`);
}

function splitFlowItems(inner, lineNo) {
  const items = [];
  let start = 0;
  let bracketDepth = 0;
  let braceDepth = 0;
  let quote = null;
  let escaped = false;
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        if (inner[i + 1] === "'") i++;
        else quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth--;
    else if (ch === "{") braceDepth++;
    else if (ch === "}") braceDepth--;
    else if (ch === "," && bracketDepth === 0 && braceDepth === 0) {
      items.push(inner.slice(start, i).trim());
      start = i + 1;
    }
  }
  if (quote !== null || bracketDepth !== 0 || braceDepth !== 0) {
    throw new Error(`YAML line ${lineNo}: malformed flow collection`);
  }
  const tail = inner.slice(start).trim();
  if (tail.length > 0) items.push(tail);
  return items;
}

function findMappingColon(text) {
  let quote = null;
  let escaped = false;
  let bracketDepth = 0;
  let braceDepth = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote === '"') {
      if (escaped) escaped = false;
      else if (ch === "\\") escaped = true;
      else if (ch === '"') quote = null;
      continue;
    }
    if (quote === "'") {
      if (ch === "'") {
        if (text[i + 1] === "'") i++;
        else quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      continue;
    }
    if (ch === "[") bracketDepth++;
    else if (ch === "]") bracketDepth = Math.max(0, bracketDepth - 1);
    else if (ch === "{") braceDepth++;
    else if (ch === "}") braceDepth = Math.max(0, braceDepth - 1);
    else if (ch === ":" && bracketDepth === 0 && braceDepth === 0) {
      const next = text[i + 1];
      if (next === undefined || next === " " || next === "\t") {
        return i;
      }
    }
  }
  return -1;
}

function parseKeyToken(rawKey, lineNo) {
  const key = rawKey.trim();
  if (!key) throw new Error(`YAML line ${lineNo}: empty mapping key`);
  if (key.startsWith('"')) return parseDoubleQuoted(key, lineNo);
  if (key.startsWith("'")) return parseSingleQuoted(key, lineNo);
  return key;
}

function parseScalar(raw, lineNo) {
  const s = raw.trim();
  if (s === "") return null;
  if (s.startsWith('"')) return parseDoubleQuoted(s, lineNo);
  if (s.startsWith("'")) return parseSingleQuoted(s, lineNo);
  if (s.startsWith("[")) {
    const end = findMatchingFlowEnd(s, 0, "[", "]", lineNo);
    if (s.slice(end + 1).trim() !== "") {
      throw new Error(`YAML line ${lineNo}: unexpected trailing characters after "]"`);
    }
    const inner = s.slice(1, end).trim();
    if (!inner) return [];
    return splitFlowItems(inner, lineNo).map((item) => parseScalar(item, lineNo));
  }
  if (s.startsWith("{")) {
    const end = findMatchingFlowEnd(s, 0, "{", "}", lineNo);
    if (s.slice(end + 1).trim() !== "") {
      throw new Error(`YAML line ${lineNo}: unexpected trailing characters after "}"`);
    }
    const inner = s.slice(1, end).trim();
    if (!inner) return {};
    const obj = {};
    for (const part of splitFlowItems(inner, lineNo)) {
      const colon = findMappingColon(part);
      if (colon === -1) {
        throw new Error(`YAML line ${lineNo}: expected "key: value" inside flow mapping`);
      }
      const key = parseKeyToken(part.slice(0, colon), lineNo);
      const val = parseScalar(part.slice(colon + 1), lineNo);
      setSafeProp(obj, key, val);
    }
    return obj;
  }
  if (s === "true") return true;
  if (s === "false") return false;
  if (s === "null" || s === "~") return null;
  if (/^[+-]?(?:0|[1-9][0-9]*)$/.test(s)) {
    const n = Number(s);
    if (Number.isSafeInteger(n)) return n;
    return s;
  }
  if (/^[+-]?(?:[0-9]+\.[0-9]*|\.[0-9]+|[0-9]+[eE][+-]?[0-9]+)$/.test(s)) {
    const n = Number(s);
    if (Number.isFinite(n)) return n;
  }
  return s;
}

function isSequenceItem(text) {
  return text === "-" || text.startsWith("- ");
}

function tokenizeYaml(text) {
  const normalized = String(text ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/\r\n/g, "\n")
    .replace(/\r/g, "\n");
  const rawLines = normalized.split("\n");
  const tokens = [];
  for (let i = 0; i < rawLines.length; i++) {
    const lineNo = i + 1;
    const raw = rawLines[i];
    const withoutComment = stripInlineComment(raw);
    if (withoutComment.trim() === "") continue;
    let indent = 0;
    while (indent < withoutComment.length) {
      const ch = withoutComment[indent];
      if (ch === " ") indent++;
      else if (ch === "\t") {
        throw new Error(`YAML line ${lineNo}: tabs are not allowed for indentation`);
      } else {
        break;
      }
    }
    const content = withoutComment.slice(indent).trimEnd();
    if (content === "---" || content === "...") continue;
    tokens.push({ lineNo, indent, content });
  }
  return tokens;
}

function parseBlock(tokens, state, expectedIndent) {
  const first = tokens[state.idx];
  if (!first || first.indent < expectedIndent) return null;
  if (isSequenceItem(first.content)) {
    return parseSequence(tokens, state, first.indent);
  }
  return parseMapping(tokens, state, first.indent);
}

function parseSequence(tokens, state, indent) {
  const arr = [];
  while (state.idx < tokens.length) {
    const tok = tokens[state.idx];
    if (tok.indent < indent) break;
    if (tok.indent > indent) {
      throw new Error(`YAML line ${tok.lineNo}: unexpected indentation`);
    }
    if (!isSequenceItem(tok.content)) break;

    const restRaw = tok.content.slice(1);
    const leadingSpaces = restRaw.length - restRaw.trimStart().length;
    const afterDash = restRaw.trimStart();
    const itemIndent = tok.indent + 1 + Math.max(leadingSpaces, 1);
    state.idx++;

    if (afterDash === "") {
      const next = tokens[state.idx];
      if (next && next.indent > indent) {
        arr.push(parseBlock(tokens, state, next.indent));
      } else {
        arr.push(null);
      }
      continue;
    }

    if (isSequenceItem(afterDash)) {
      tokens.splice(state.idx, 0, {
        lineNo: tok.lineNo,
        indent: itemIndent,
        content: afterDash,
      });
      arr.push(parseSequence(tokens, state, itemIndent));
      continue;
    }

    const colon = findMappingColon(afterDash);
    if (colon !== -1) {
      const obj = {};
      const key = parseKeyToken(afterDash.slice(0, colon), tok.lineNo);
      const valRaw = afterDash.slice(colon + 1).trim();
      if (valRaw !== "") {
        setSafeProp(obj, key, parseScalar(valRaw, tok.lineNo));
      } else {
        const next = tokens[state.idx];
        if (next && next.indent > itemIndent) {
          setSafeProp(obj, key, parseBlock(tokens, state, next.indent));
        } else {
          setSafeProp(obj, key, null);
        }
      }
      if (state.idx < tokens.length && tokens[state.idx].indent > indent) {
        const extraIndent = tokens[state.idx].indent;
        if (extraIndent !== itemIndent) {
          throw new Error(
            `YAML line ${tokens[state.idx].lineNo}: inconsistent indentation in sequence mapping`,
          );
        }
        const extra = parseMapping(tokens, state, itemIndent);
        for (const [k, v] of Object.entries(extra)) {
          setSafeProp(obj, k, v);
        }
      }
      arr.push(obj);
      continue;
    }

    arr.push(parseScalar(afterDash, tok.lineNo));
  }
  return arr;
}

function parseMapping(tokens, state, indent) {
  const obj = {};
  while (state.idx < tokens.length) {
    const tok = tokens[state.idx];
    if (tok.indent < indent) break;
    if (tok.indent > indent) {
      throw new Error(`YAML line ${tok.lineNo}: unexpected indentation`);
    }
    if (isSequenceItem(tok.content)) {
      throw new Error(`YAML line ${tok.lineNo}: unexpected sequence item inside mapping`);
    }
    const colon = findMappingColon(tok.content);
    if (colon === -1) {
      throw new Error(`YAML line ${tok.lineNo}: expected "key: value" mapping entry`);
    }
    const key = parseKeyToken(tok.content.slice(0, colon), tok.lineNo);
    const valRaw = tok.content.slice(colon + 1).trim();
    state.idx++;

    if (valRaw !== "") {
      setSafeProp(obj, key, parseScalar(valRaw, tok.lineNo));
      continue;
    }

    const next = tokens[state.idx];
    if (!next || next.indent < indent) {
      setSafeProp(obj, key, null);
    } else if (next.indent > indent) {
      setSafeProp(obj, key, parseBlock(tokens, state, next.indent));
    } else if (isSequenceItem(next.content)) {
      // 允许 YAML 中 `-` 与父级 key 同列缩进。
      setSafeProp(obj, key, parseSequence(tokens, state, next.indent));
    } else {
      setSafeProp(obj, key, null);
    }
  }
  return obj;
}

export function parseYaml(text) {
  const tokens = tokenizeYaml(text);
  if (tokens.length === 0) return {};
  const state = { idx: 0 };
  const result = parseBlock(tokens, state, tokens[0].indent);
  if (state.idx < tokens.length) {
    throw new Error(`YAML line ${tokens[state.idx].lineNo}: unexpected trailing content`);
  }
  return result === null ? {} : result;
}

function getCliValues(argv) {
  const list = Array.isArray(argv) ? argv : [];
  const out = {};
  const takeValue = (idx, name, allowBareBool = false) => {
    const next = list[idx + 1];
    if (next !== undefined && !next.startsWith("--")) {
      return next;
    }
    if (allowBareBool) return "true";
    throw new Error(`CLI option --${name} requires a value`);
  };
  for (let i = 0; i < list.length; i++) {
    const arg = String(list[i]);
    if (!arg.startsWith("--")) continue;
    const eq = arg.indexOf("=");
    const name = eq === -1 ? arg.slice(2) : arg.slice(2, eq);
    const hasInline = eq !== -1;
    const inlineVal = hasInline ? arg.slice(eq + 1) : undefined;
    switch (name) {
      case "config":
      case "mode":
      case "host":
      case "http-port":
      case "ws-port":
      case "auth-mode":
      case "admin-port":
      case "admin-host":
        out[name] = hasInline ? inlineVal : takeValue(i, name, false);
        if (!hasInline) i++;
        break;
      case "admin-enabled":
        out[name] = hasInline ? inlineVal : takeValue(i, name, true);
        if (!hasInline && list[i + 1] !== undefined && !String(list[i + 1]).startsWith("--")) {
          i++;
        }
        break;
      default:
        break;
    }
  }
  return out;
}

function parsePort(value, label) {
  if (typeof value === "boolean" || value === null || value === undefined || value === "") {
    throw new Error(`invalid ${label}: expected integer port 1..65535`);
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 65535) {
    throw new Error(`invalid ${label}: "${value}" (expected integer 1..65535)`);
  }
  return n;
}

function parsePositiveInt(value, label) {
  if (typeof value === "boolean" || value === null || value === undefined || value === "") {
    throw new Error(`invalid ${label}: expected positive integer`);
  }
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1) {
    throw new Error(`invalid ${label}: "${value}" (expected positive integer)`);
  }
  return n;
}

function parseBoolean(value, label) {
  if (typeof value === "boolean") return value;
  if (typeof value === "string") {
    const s = value.trim().toLowerCase();
    if (s === "true" || s === "1" || s === "yes" || s === "on") return true;
    if (s === "false" || s === "0" || s === "no" || s === "off") return false;
  }
  if (value === 1) return true;
  if (value === 0) return false;
  throw new Error(`invalid ${label}: "${value}" (expected boolean)`);
}

function parseNonEmptyString(value, label) {
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`invalid ${label}: expected non-empty string`);
  }
  return value.trim();
}

function parseEnum(value, allowed, label) {
  if (typeof value !== "string" || !allowed.includes(value)) {
    throw new Error(`invalid ${label}: "${value}" (expected one of: ${allowed.join(", ")})`);
  }
  return value;
}

function defaultServerEntry(wsPort) {
  return {
    sid: 1,
    sn: "本地服",
    pf: "xkbeta",
    h: "auto",
    port: wsPort,
    isWss: false,
    state: SERVER_STATE_NORMAL,
    isOpen: true,
    is_full: false,
    new: false,
  };
}

function normalizeServerEntry(raw, idx, fallbackPort, seenSids) {
  const label = `dispatch.servers[${idx}]`;
  if (!isPlainObject(raw)) {
    throw new Error(`invalid ${label}: expected mapping object`);
  }
  const sid = parsePositiveInt(raw.sid, `${label}.sid`);
  if (seenSids.has(sid)) {
    throw new Error(`invalid ${label}.sid: duplicate server id ${sid}`);
  }
  seenSids.add(sid);

  const sn = raw.sn === undefined || raw.sn === null
    ? `服务器${sid}`
    : parseNonEmptyString(String(raw.sn), `${label}.sn`);
  const pf = raw.pf === undefined || raw.pf === null
    ? "xkbeta"
    : parseNonEmptyString(String(raw.pf), `${label}.pf`);
  const h = raw.h === undefined || raw.h === null
    ? "auto"
    : parseNonEmptyString(String(raw.h), `${label}.h`);
  const port = raw.port === undefined || raw.port === null
    ? fallbackPort
    : parsePort(raw.port, `${label}.port`);
  const isWss = raw.isWss === undefined ? false : parseBoolean(raw.isWss, `${label}.isWss`);

  let state = SERVER_STATE_NORMAL;
  if (raw.state !== undefined && raw.state !== null) {
    const stateNum = Number(raw.state);
    if (typeof raw.state === "boolean" || !Number.isInteger(stateNum) || (stateNum !== 0 && stateNum !== 1)) {
      throw new Error(`invalid ${label}.state: "${raw.state}" (expected 0=normal or 1=closed)`);
    }
    state = stateNum;
  }

  const isOpen = raw.isOpen === undefined ? true : parseBoolean(raw.isOpen, `${label}.isOpen`);
  const is_full = raw.is_full === undefined ? false : parseBoolean(raw.is_full, `${label}.is_full`);
  const isNew = raw.new === undefined ? false : parseBoolean(raw.new, `${label}.new`);

  return { sid, sn, pf, h, port, isWss, state, isOpen, is_full, new: isNew };
}

function resolveConfigPath({ cliConfig, configPath, envConfig, serverRoot }) {
  if (cliConfig !== undefined) return { path: path.resolve(cliConfig), explicit: true };
  if (configPath !== undefined && configPath !== null && configPath !== "") {
    return { path: path.resolve(configPath), explicit: true };
  }
  if (envConfig !== undefined && envConfig !== "") {
    return { path: path.resolve(envConfig), explicit: true };
  }
  const base = path.resolve(serverRoot || DEFAULT_SERVER_ROOT);
  for (const name of ["server.yaml", "server.yml"]) {
    const candidate = path.join(base, name);
    if (fs.existsSync(candidate)) return { path: candidate, explicit: false };
  }
  return { path: null, explicit: false };
}

export function loadServerConfig({
  configPath,
  argv = process.argv,
  env = process.env,
  serverRoot = DEFAULT_SERVER_ROOT,
} = {}) {
  const cli = getCliValues(argv);
  const envObj = env || {};
  const resolved = resolveConfigPath({
    cliConfig: cli.config,
    configPath,
    envConfig: envObj.XK_CONFIG,
    serverRoot,
  });

  let raw = {};
  let sourcePath = null;
  if (resolved.path) {
    if (!fs.existsSync(resolved.path)) {
      throw new Error(`server config file not found: ${resolved.path}`);
    }
    const text = fs.readFileSync(resolved.path, "utf8");
    const parsed = parseYaml(text);
    if (!isPlainObject(parsed)) {
      throw new Error(`invalid server config ${resolved.path}: root must be a YAML mapping`);
    }
    raw = parsed;
    sourcePath = resolved.path;
  }

  for (const section of ["http", "ws", "dispatch", "auth", "gm", "admin"]) {
    if (raw[section] !== undefined && raw[section] !== null && !isPlainObject(raw[section])) {
      throw new Error(`invalid config section "${section}": expected mapping object`);
    }
  }

  const rawHttp = raw.http || {};
  const rawWs = raw.ws || {};
  const rawDispatch = raw.dispatch || {};
  const rawAuth = raw.auth || {};
  const rawGm = raw.gm || {};
  const rawAdmin = raw.admin || {};

  const modeRaw = cli.mode ?? envObj.XK_MODE ?? raw.mode ?? "all";
  const mode = parseEnum(modeRaw, VALID_MODES, "mode");

  const hostOverride = cli.host ?? envObj.XK_HOST;
  const httpHost = parseNonEmptyString(
    hostOverride ?? rawHttp.host ?? "0.0.0.0",
    "http.host",
  );
  const httpPort = parsePort(
    cli["http-port"] ?? envObj.HTTP_PORT ?? rawHttp.port ?? 8088,
    "http.port",
  );

  const wsHost = parseNonEmptyString(
    hostOverride ?? rawWs.host ?? "0.0.0.0",
    "ws.host",
  );
  const wsPort = parsePort(
    cli["ws-port"] ?? envObj.WS_PORT ?? rawWs.port ?? 9001,
    "ws.port",
  );

  let servers;
  if (rawDispatch.servers === undefined || rawDispatch.servers === null) {
    servers = [defaultServerEntry(wsPort)];
  } else {
    if (!Array.isArray(rawDispatch.servers) || rawDispatch.servers.length === 0) {
      throw new Error("invalid dispatch.servers: expected non-empty array");
    }
    const seenSids = new Set();
    servers = rawDispatch.servers.map((entry, idx) =>
      normalizeServerEntry(entry, idx, wsPort, seenSids),
    );
  }

  const authMode = parseEnum(
    cli["auth-mode"] ?? envObj.XK_AUTH_MODE ?? rawAuth.mode ?? "local",
    VALID_AUTH_MODES,
    "auth.mode",
  );
  const authSecret = rawAuth.secret === undefined || rawAuth.secret === null
    ? ""
    : typeof rawAuth.secret === "string"
      ? rawAuth.secret
      : String(rawAuth.secret);
  const tokenTtlSec = rawAuth.tokenTtlSec === undefined || rawAuth.tokenTtlSec === null
    ? 604800
    : parsePositiveInt(rawAuth.tokenTtlSec, "auth.tokenTtlSec");
  const allowRegister = rawAuth.allowRegister === undefined || rawAuth.allowRegister === null
    ? true
    : parseBoolean(rawAuth.allowRegister, "auth.allowRegister");

  const gmEnabled = rawGm.enabled === undefined || rawGm.enabled === null
    ? true
    : parseBoolean(rawGm.enabled, "gm.enabled");
  const defaultAllowNewUsers = rawGm.defaultAllowNewUsers === undefined || rawGm.defaultAllowNewUsers === null
    ? true
    : parseBoolean(rawGm.defaultAllowNewUsers, "gm.defaultAllowNewUsers");

  const adminEnabled = parseBoolean(
    cli["admin-enabled"] ?? envObj.XK_ADMIN_ENABLED ?? rawAdmin.enabled ?? false,
    "admin.enabled",
  );
  const adminHost = parseNonEmptyString(
    cli["admin-host"] ?? envObj.XK_ADMIN_HOST ?? rawAdmin.host ?? "127.0.0.1",
    "admin.host",
  );
  const adminPort = parsePort(
    cli["admin-port"] ?? envObj.XK_ADMIN_PORT ?? rawAdmin.port ?? 8091,
    "admin.port",
  );
  const adminUsername = rawAdmin.username === undefined || rawAdmin.username === null
    ? "admin"
    : parseNonEmptyString(String(rawAdmin.username), "admin.username");
  const adminPassword = rawAdmin.password === undefined || rawAdmin.password === null
    ? ""
    : typeof rawAdmin.password === "string"
      ? rawAdmin.password
      : String(rawAdmin.password);

  return {
    mode,
    http: { host: httpHost, port: httpPort },
    ws: { host: wsHost, port: wsPort },
    dispatch: { servers },
    auth: {
      mode: authMode,
      secret: authSecret,
      tokenTtlSec,
      allowRegister,
    },
    gm: {
      enabled: gmEnabled,
      defaultAllowNewUsers,
    },
    admin: {
      enabled: adminEnabled,
      host: adminHost,
      port: adminPort,
      username: adminUsername,
      password: adminPassword,
    },
    sourcePath,
  };
}
