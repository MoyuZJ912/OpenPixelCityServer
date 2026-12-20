// 指尖像素城配置表加载器。
//
// 运行时配置来自 projectRoot/server_root/config/*.bin（优先）：
//   [len:u32 LE，4 字节各自 ^40][密文正文]
//   正文字节与 [40, 18] 循环 XOR，取前 len 字节按 UTF-8 解码，再 JSON.parse。
// 正文末尾还有 1 个填充字节（密文为 0，常见为 NUL 终结符），不属于 JSON。
//
// remote/bcpzdir 是 Cocos 资源包目录，旧副本文件名是 UUID（config.<hash>.json
// 的 paths/uuids/versions.native 映射）。旧副本只用于兜底（server_root 缺失或
// 解密失败）以及核对 7 个服务器端已更新的配置表。
import fs from "node:fs/promises";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";

/** CCByte.getUTF8OfKey(4648) */
export const KEY_4648 = 4648;
/** 头部长度字段与正文奇数字节的 XOR key：4648 & 0xff */
export const KEY_LOW = KEY_4648 & 0xff; // 40
/** 正文偶数字节的 XOR key：(4648 >> 8) & 0xff */
export const KEY_HIGH = (KEY_4648 >> 8) & 0xff; // 18
export const BODY_XOR = Object.freeze([KEY_LOW, KEY_HIGH]);

/** 服务器端比 remote/bcpzdir 更新的 7 个表（顺序与交接文档一致）。 */
export const UPDATED_TABLES = Object.freeze([
  "c4h5arge_cfg",
  "g4i5ft_cfg",
  "a4c5tivity_gift_cfg",
  "g4e5ar_cfg",
  "yy_gold_stone_cfg",
  "yy_wish_recruit_cfg",
  "yy_hero_token_new_cfg",
]);

const BASE64_KEYS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const BASE64_LOOKUP = new Map([...BASE64_KEYS].map((ch, i) => [ch, i]));
const HEX_CHARS = "0123456789abcdef";

/** 把 get/has/source 的参数规整成不带目录、不带 .bin 的表名。 */
export function normalizeConfigName(name) {
  if (typeof name !== "string") return "";
  const base = name.replace(/\\/g, "/").split("/").pop() ?? "";
  return base.replace(/\.bin$/i, "");
}

/**
 * Cocos 压缩 UUID（22 字符 base64）还原成标准 36 字符 UUID。
 * 与引擎 decodeUuid 一致：前 2 位原样保留，其余每 2 字符还原 3 位 hex。
 */
export function decodeCocosUuid(compressed) {
  if (typeof compressed !== "string") return compressed;
  const leaf = compressed.split("@")[0];
  if (leaf.length !== 22) return leaf;
  let hex = leaf.slice(0, 2);
  for (let i = 2; i < 22; i += 2) {
    const lhs = BASE64_LOOKUP.get(leaf[i]);
    const rhs = BASE64_LOOKUP.get(leaf[i + 1]);
    if (lhs === undefined || rhs === undefined) return leaf;
    hex += HEX_CHARS[lhs >> 2];
    hex += HEX_CHARS[((lhs & 3) << 2) | (rhs >> 4)];
    hex += HEX_CHARS[rhs & 0xf];
  }
  if (hex.length !== 32) return leaf;
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * 解密一个配置 .bin，返回 JSON 的 UTF-8 字节（已截掉末尾填充字节）。
 * 不修改入参。
 */
export function decryptConfig(buffer) {
  const raw = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer);
  if (raw.length < 4) throw new Error(`config too short: ${raw.length} bytes`);

  const header = Buffer.from(raw.subarray(0, 4));
  for (let i = 0; i < 4; i++) header[i] ^= KEY_LOW;
  const length = header.readUInt32LE(0);
  if (length > raw.length - 4) {
    throw new Error(`config length ${length} exceeds payload ${raw.length - 4}`);
  }

  const body = Buffer.from(raw.subarray(4));
  for (let i = 0; i < body.length; i++) body[i] ^= BODY_XOR[i & 1];
  return body.subarray(0, length);
}

/** 解密并 JSON.parse 一个配置 .bin。顶层必须是对象或数组。 */
export function parseConfig(buffer) {
  const parsed = JSON.parse(decryptConfig(buffer).toString("utf8"));
  if (parsed === null || typeof parsed !== "object") {
    throw new Error("config JSON top-level must be an object or array");
  }
  return parsed;
}

function versionIndex(versionsNative) {
  const versions = new Map();
  if (Array.isArray(versionsNative)) {
    for (let i = 0; i + 1 < versionsNative.length; i += 2) {
      versions.set(Number(versionsNative[i]), versionsNative[i + 1]);
    }
  } else if (versionsNative && typeof versionsNative === "object") {
    for (const [k, v] of Object.entries(versionsNative)) {
      if (typeof v === "string") versions.set(Number(k), v);
    }
  }
  return versions;
}

/**
 * 读取 remote/bcpzdir 的旧配置副本映射：表名 -> .bin 绝对路径。
 * 目录或索引不存在时返回空 Map（配置加载仍可使用 server_root）。
 */
export async function indexBcpzdirConfigs(projectRoot) {
  const base = path.join(projectRoot, "remote", "bcpzdir");
  let entries;
  try {
    entries = await fs.readdir(base);
  } catch {
    return new Map();
  }
  const configFile = entries.filter((f) => /^config\.[^.]+\.json$/.test(f)).sort()[0];
  if (!configFile) return new Map();

  let bundle;
  try {
    bundle = JSON.parse(await fs.readFile(path.join(base, configFile), "utf8"));
  } catch {
    return new Map();
  }

  const uuids = Array.isArray(bundle.uuids) ? bundle.uuids : [];
  const versions = versionIndex(bundle.versions?.native);
  const out = new Map();
  for (const [key, value] of Object.entries(bundle.paths ?? {})) {
    if (!Array.isArray(value) || typeof value[0] !== "string") continue;
    const name = normalizeConfigName(value[0]);
    if (!name) continue;

    let uuidIndex = Number(key);
    if (!Number.isInteger(uuidIndex) || uuidIndex < 0 || uuidIndex >= uuids.length) {
      uuidIndex = uuids.indexOf(key);
    }
    if (uuidIndex < 0 || uuidIndex >= uuids.length) continue;

    const compressed = uuids[uuidIndex];
    const hash = versions.get(uuidIndex);
    if (typeof compressed !== "string" || typeof hash !== "string" || !hash) continue;

    const uuid = decodeCocosUuid(compressed);
    const file = path.join(base, "native", uuid.slice(0, 2), `${uuid}.${hash}.bin`);
    out.set(name, file);
  }
  return out;
}

/** 规范表名清单：server_root/config/*.bin，并在 _meta 计划存在时并入其配置名单。 */
async function collectCanonicalNames(projectRoot, serverNames) {
  const names = new Set(serverNames);
  try {
    const plan = JSON.parse(
      await fs.readFile(path.join(projectRoot, "_meta", "server-root-plan.json"), "utf8"),
    );
    for (const item of Array.isArray(plan?.items) ? plan.items : []) {
      if (!item || item.kind !== "config") continue;
      const name = normalizeConfigName(item.name ?? item.path ?? "");
      if (name) names.add(name);
    }
  } catch {
    // _meta 计划只是名字补全来源；缺失时以实际 server_root 文件为准。
  }
  return [...names].sort();
}

/**
 * 加载 projectRoot 下的全部配置。
 *
 * @param {string} projectRoot 指尖像素城目录（包含 server_root/、remote/bcpzdir/）
 * @returns {Promise<{
 *   get(name: string): any,
 *   names(): string[],
 *   has(name: string): boolean,
 *   all(): Map<string, any>,
 *   source(name: string): "server_root" | "bcpzdir" | undefined,
 *   differences(): string[]
 * }>}
 */
export async function loadConfigs(projectRoot) {
  if (!projectRoot) throw new Error("projectRoot is required");
  const root = path.resolve(projectRoot);
  const configDir = path.join(root, "server_root", "config");

  let dirEntries;
  try {
    dirEntries = await fs.readdir(configDir);
  } catch (err) {
    throw new Error(`cannot read config directory ${configDir}: ${err?.message ?? err}`);
  }
  const serverNames = dirEntries
    .filter((f) => /\.bin$/i.test(f))
    .map((f) => f.replace(/\.bin$/i, ""))
    .sort();
  const names = await collectCanonicalNames(root, serverNames);
  const oldPaths = await indexBcpzdirConfigs(root);

  const configs = new Map();
  const sources = new Map();
  const failures = [];

  for (const name of names) {
    let parsed;
    let source = "server_root";
    try {
      parsed = parseConfig(await fs.readFile(path.join(configDir, `${name}.bin`)));
    } catch (serverError) {
      const oldPath = oldPaths.get(name);
      if (!oldPath) {
        failures.push(`${name}: ${serverError?.message ?? serverError}`);
        continue;
      }
      try {
        parsed = parseConfig(await fs.readFile(oldPath));
        source = "bcpzdir";
      } catch (oldError) {
        failures.push(
          `${name}: server_root=${serverError?.message ?? serverError}; bcpzdir=${oldError?.message ?? oldError}`,
        );
        continue;
      }
    }
    configs.set(name, parsed);
    sources.set(name, source);
  }

  if (failures.length > 0) {
    const error = new Error(`failed to load ${failures.length} config(s):\n${failures.join("\n")}`);
    error.configFailures = failures;
    throw error;
  }

  // 核对 7 个已知更新表：解密远端旧副本，并与当前 server_root 解析结果做深比较。
  const differing = [];
  for (const name of UPDATED_TABLES) {
    const current = configs.get(name);
    if (current === undefined) continue;
    const oldPath = oldPaths.get(name);
    if (!oldPath) continue;
    try {
      const oldParsed = parseConfig(await fs.readFile(oldPath));
      if (!isDeepStrictEqual(oldParsed, current)) differing.push(name);
    } catch {
      // 对比旧副本失败不影响主配置加载；差异清单保持保守（不列入）。
    }
  }

  const sortedNames = [...configs.keys()].sort();
  const differences = Object.freeze([...differing]);

  return {
    /** 接受带/不带 .bin；不存在时返回 undefined。 */
    get(name) {
      return configs.get(normalizeConfigName(name));
    },
    /** 197 个去 .bin 表名（排序后的副本）。 */
    names() {
      return [...sortedNames];
    },
    has(name) {
      return configs.has(normalizeConfigName(name));
    },
    /** 返回 Map<表名, 解析后的 JSON> 的副本。 */
    all() {
      return new Map(configs);
    },
    /** 该表实际来源；不存在时 undefined。 */
    source(name) {
      return sources.get(normalizeConfigName(name));
    },
    /** UPDATED_TABLES 中解密后 JSON 与 bcpzdir 旧副本确实不同的表名。 */
    differences() {
      return [...differences];
    },
  };
}
