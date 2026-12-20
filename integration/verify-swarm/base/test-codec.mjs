// 独立编解码自测 + 从真实客户端源码推导的端序/帧格式证据。
// 运行：node test-codec.mjs
import fs from "node:fs";
import {
  xorByKey,
  encodeFields,
  decodeFields,
  buildSCFrame,
  parseServerFrameClient,
  clientReadHeader,
  splitInt64,
  hex,
  fromHex,
} from "./lib/codec.mjs";

const BASE = new URL("../../..", import.meta.url).pathname.replace(/\/$/, "");
const results = [];
function check(name, ok, detail = "") {
  results.push({ name, ok: !!ok, detail: String(detail).slice(0, 500) });
  console.log(ok ? "PASS" : "FAIL", name, detail);
}

// ---------- 1. 源码定位 ----------
const ENGINE = `${BASE}/指尖像素城/app/cocos-js/cc.1f122.js`;
const src = fs.readFileSync(ENGINE, "utf8");
const idxJson = JSON.parse(
  fs.readFileSync(`${BASE}/指尖像素城/_meta/xkpro.decoded.json`, "utf8"),
);

function snippetAt(needle, pad = 220) {
  const i = src.indexOf(needle);
  return i < 0 ? null : { offset: i, text: src.slice(Math.max(0, i - pad), i + needle.length + pad) };
}

const sEndian = snippetAt("this.$curEndian=!0", 60);
check(
  "源码: CCByte 构造器 this.$curEndian=!0（true 直接传给 DataView => littleEndian）",
  !!sEndian && sEndian.text.includes("this.$curEndian=!0"),
  sEndian ? `offset=${sEndian.offset}` : "not found",
);
const sSetUInt = snippetAt("e.setUInt=function(t){this.validateView(4)", 120);
check(
  "源码: setUInt 调用 setUint32(this.$wpos,t,this.$curEndian)",
  src.includes("this.$useView.setUint32(this.$wpos,t,this.$curEndian)"),
  sSetUInt ? `offset=${sSetUInt.offset}` : "text not found",
);
const sGetDeUInt = snippetAt("e.getDeUInt=function(t)", 0);
check(
  "源码: getDeUInt 先 decryptByte(t,4) 读完再 decryptByte(t,4) 还原",
  src.includes("this.decryptByte(t,4),e=this.$useView.getUint32(this.$rpos,this.$curEndian),this.decryptByte(t,4)"),
  sGetDeUInt ? `offset=${sGetDeUInt.offset}` : "not found",
);
const sOutDatas = snippetAt("e.outDatas=function(t,e)", 60);
check(
  "源码: outDatas 帧 = setUInt(codecLen+3) + setUShort(id) + setByte(useIdx) + setBytes(codec)",
  src.includes("var c=s.wtLen+3,l=c+4,u=this.$sendStream;u.viewSize=l,u.setUInt(c),u.setUShort(t),u.setByte(n),u.setBytes(s),u.encodeByKey(this.$useKey,32,32)"),
  sOutDatas ? `offset=${sOutDatas.offset}` : "not found",
);
const sCheck = snippetAt("e.checkDatas=function()", 0);
check(
  "源码: checkDatas 读 totalLen=getDeUInt(key)、id=getDeUShort(key)，取 totalLen-2 字节后 encodeByKey(key,26,32)，无内层 id",
  src.includes("var e=this.$useKey,n=t.getDeUInt(e);") &&
    src.includes("var i,r=t.getDeUShort(e);(n-=2)<0&&(n=0)") &&
    src.includes("t.getBytes(c,0,n),c.encodeByKey(e,26,32)"),
  sCheck ? `offset=${sCheck.offset}` : "not found",
);
const sInServerKey = snippetAt("this.$useKey=1", 20);
check("源码: inServer() 结尾 this.$useKey=1（首个 10006 用 key=1）", !!sInServerKey, sInServerKey ? `offset=${sInServerKey.offset}` : "not found");
check("源码: GNetWork 构造器 $useIdx=-3", src.includes("this.$useIdx=-3,this.$useKey=1"), "");
const gameSrc = fs.readFileSync(`${BASE}/指尖像素城/app/src/bundle-scripts/main/index.71f58.js`, "utf8");
const i10006 = gameSrc.indexOf("K.bc1p10006r=function(c){this.netMgr.setUseParam(c.s2e3q,c.k2e3y)");
check(
  "源码: 客户端收到 10006 后 setUseParam(c.s2e3q,c.k2e3y) 并立刻 bc1ToSer(10002)",
  i10006 >= 0 && gameSrc.slice(i10006, i10006 + 320).includes("this.bc1ToSer(10002)"),
  i10006 >= 0 ? `offset=${i10006}` : "not found",
);
const sSendSeq = snippetAt("n>=127?n=0:n++", 80);
check("源码: 客户端发送后 seq 自增，>=127 归 0", !!sSendSeq, sSendSeq ? `offset=${sSendSeq.offset}` : "not found");
const sEH = snippetAt("function EH(t){return t.hByte.toString()+\"~\"+t.lByte.toString()}", 0);
const sCH = snippetAt("function CH(t){var e=0,n=0;if(t)", 0);
check(
  "源码: int64 辅助 EH 输出 h~l，CH 仅按 ~ 拆分（无 ~ 时 h=l=0）",
  !!sEH && !!sCH && src.includes("n.setUInt(s.lByte),n.setInt(s.hByte)"),
  `EH@${sEH?.offset} CH@${sCH?.offset}`,
);
// 10006 schema
const h06 = idxJson.s1toc2["10006"];
check(
  "协议表: 10006 S→C 字段只有 s2e3q:uint8,k2e3y:uint8；id 0x2716 => 39/22",
  Array.isArray(h06) && h06.length === 2 && h06[0].name === "s2e3q" && h06[1].name === "k2e3y" &&
    ((10006 >> 8) & 0xff) === 39 && (10006 & 0xff) === 22,
  JSON.stringify(h06),
);

// ---------- 2. DataView 端序实证 ----------
{
  const dv = new DataView(new ArrayBuffer(8));
  dv.setUint32(0, 4, true);
  const le = hex(new Uint8Array(dv.buffer, 0, 4));
  dv.setUint32(0, 4, false);
  const be = hex(new Uint8Array(dv.buffer, 0, 4));
  check("JS DataView: setUint32(4,true) 为小端 04000000、false 为大端 00000004", le === "04000000" && be === "00000004", `le=${le} be=${be}`);
  check("端序方向: 真实客户端 $curEndian=true => 小端；SWARM-CONTRACT §0.4 的『大端』与源码不符", le === "04000000", "");
}

// ---------- 3. encodeByKey 语义 ----------
function refXor(buf, key, front, back) {
  const n = buf.length;
  const k = key & 0xff;
  const c = front > 0 ? Math.min(front, n) : 0;
  if (front <= 0 && back <= 0) {
    for (let i = 0; i < n; i++) buf[i] ^= k;
    return;
  }
  for (let i = 0; i < c; i++) buf[i] ^= k;
  if (back > 0) {
    const h = Math.min(back, n - c);
    for (let i = n - h; i < n; i++) buf[i] ^= k;
  }
}
{
  let ok = true;
  for (let n = 0; n <= 100; n++) {
    for (const [front, back] of [[32, 32], [26, 32], [32, 0], [0, 32], [0, 0], [3, 5]]) {
      const a = new Uint8Array(n);
      for (let i = 0; i < n; i++) a[i] = (i * 13 + 7) & 255;
      const b = a.slice();
      xorByKey(a, 22, front, back);
      refXor(b, 22, front, back);
      if (hex(a) !== hex(b)) ok = false;
    }
  }
  check("encodeByKey 语义: 先 XOR 前 min(front,len)，再 XOR 剩余部分末尾 min(back,len-front)", ok, "");
  // len<=front+back 时每字节只异或一次（不是双重抵消）
  const z = new Uint8Array(40);
  const z2 = new Uint8Array(40);
  xorByKey(z, 22, 32, 32);
  for (let i = 0; i < 40; i++) z2[i] ^= 22;
  check("长度 40<=32+32 时整帧每字节异或一次（旧 frame_sim 的『双重抵消』不成立）", hex(z) === hex(z2), hex(z).slice(0, 24) + "...");
}

// ---------- 4. 字段编解码（小端，真实客户端） ----------
const sampleFields = [
  { name: "a8", type: "int8" },
  { name: "au8", type: "uint8" },
  { name: "a16", type: "int16" },
  { name: "au16", type: "uint16" },
  { name: "a32", type: "int32" },
  { name: "au32", type: "uint32" },
  { name: "s", type: "string" },
  { name: "i64", type: "int64" },
  { name: "arr", type: "array", fields: [{ name: "x", type: "int32" }, { name: "y", type: "string" }, { name: "z", type: "int64" }] },
];
const sampleObj = {
  a8: -5, au8: 250, a16: -12345, au16: 54321, a32: -123456789, au32: 4000000000,
  s: "指尖像素城", i64: "1~4294967295",
  arr: [{ x: 7, y: "é", z: "0~1" }, { x: -1, y: "二", z: "-1~2" }],
};
{
  const enc = encodeFields(sampleFields, sampleObj, true);
  const dec = decodeFields(sampleFields, enc, true);
  check("小端字段往返: 所有类型（含 UTF-8、int64、数组）", JSON.stringify(dec) === JSON.stringify(sampleObj), JSON.stringify(dec).slice(0, 200));
  // 逐字节对照手算：int16 -12345 = 0xCFC7 => 小端 C7 CF
  const idxA16 = 1 + 1; // a8(1)+au8(1)
  check("小端 int16(-12345) 线字节 C7CF", hex(enc.slice(idxA16, idxA16 + 2)) === "c7cf", hex(enc.slice(idxA16, idxA16 + 2)));
  // int64 "1~4294967295": lo=0xFFFFFFFF, hi=1 => 小端 FF FF FF FF 01 00 00 00
  const i64Off = 1 + 1 + 2 + 2 + 4 + 4 + (2 + Buffer.byteLength("指尖像素城"));
  check("小端 int64 先低 32 位(4294967295=ffffffff)再高 32 位(1) => ffffffff01000000",
    hex(enc.slice(i64Off, i64Off + 8)) === "ffffffff01000000",
    hex(enc.slice(i64Off, i64Off + 8)));
  check("int64 编码对照 CH: number 4294967295 无 ~ 时被写成 0~0", JSON.stringify(splitInt64(4294967295)) === '{"h":0,"l":0}', JSON.stringify(splitInt64(4294967295)));
  // 严格解码：多余字节报错
  let threw = false;
  try { decodeFields(sampleFields, new Uint8Array([...enc, 0]), true); } catch (e) { threw = /trailing/.test(e.message); }
  check("严格解码拒绝尾随字节", threw, "");
  // 数组长度：空数组 u16 0
  const e2 = encodeFields(sampleFields, { ...sampleObj, arr: [] }, true);
  const tail = e2.slice(e2.length - 2);
  check("空数组编码为 u16 0（小端 0000）", hex(tail) === "0000", hex(tail));
}

// ---------- 5. 帧往返 ----------
{
  const payload = new Uint8Array(64);
  for (let i = 0; i < 64; i++) payload[i] = (i * 7 + 3) & 255;
  let ok = true;
  for (const len of [0, 1, 2, 5, 26, 27, 32, 40, 64, 100]) {
    const c = payload.slice(0, len);
    // 客户端是 LE，服务端按 LE 构造 S→C 帧应能被客户端 checkDatas 完整还原
    const frame = buildSCFrame(10000, c, 22, true);
    const r = parseServerFrameClient(frame, 22, true);
    if (r.status !== "ok" || r.id !== 10000 || hex(r.codecBytes) !== hex(c)) ok = false;
  }
  check("S→C 帧（LE、无内层 id）长度 0..100 客户端 checkDatas 还原一致", ok, "");
  // 10006 首包 key=1
  const c06 = new Uint8Array([39, 22]);
  const good = buildSCFrame(10006, c06, 1, true);
  const r = parseServerFrameClient(good, 1, true);
  check(
    "10006 LE 帧 + key=1 解析出 id=10006, codec=2716",
    r.status === "ok" && r.id === 10006 && hex(r.codecBytes) === "2716",
    `frame=${hex(good)}`,
  );
  const be = buildSCFrame(10006, c06, 1, false);
  const hdr = clientReadHeader(be, 1, true);
  check(
    "服务端当前 BE 10006 帧被真实客户端读成 totalLen=0x04000000(67108864) => 不完整，永不出 10006",
    hdr.complete === false && hdr.wait === true && hdr.totalLen === 0x04000000,
    `beFrame=${hex(be)} clientRead=${JSON.stringify(hdr)}`,
  );
  console.log("证据: 服务端 BE 10006 frame hex =", hex(be));
  console.log("证据: 若按 LE 应为               =", hex(good));
}

// ---------- 6. C→S 帧结构 ----------
{
  // 客户端 outDatas: totalLen=codecLen+3，含 seq；首 32/剩余尾 32 XOR。
  const codec = new Uint8Array([1, 2, 3]);
  const f = new Uint8Array(10);
  const dv = new DataView(f.buffer);
  dv.setUint32(0, 6, true); dv.setUint16(4, 10002, true); f[6] = 39; f.set(codec, 7);
  xorByKey(f, 22, 32, 32);
  // 逐字节反解（模拟服务端应做的逆运算）
  const back = f.slice();
  xorByKey(back, 22, 32, 32);
  const rdv = new DataView(back.buffer);
  check(
    "C→S 帧: 含 seq 字节（第 7 字节），totalLen=3+codecLen；旧 CONTRACTS 的『无 seq、totalLen=2+len』错误",
    rdv.getUint32(0, true) === 6 && rdv.getUint16(4, true) === 10002 && back[6] === 39 && hex(back.slice(7)) === "010203",
    hex(back),
  );
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${failed.length ? "FAILED" : "ALL_OK"} ${results.length - failed.length}/${results.length}`);
if (failed.length) {
  for (const f of failed) console.log("FAILED:", f.name, f.detail);
  process.exit(1);
}
fs.writeFileSync(
  new URL("./out/codec-results.json", import.meta.url),
  JSON.stringify({ at: new Date().toISOString(), results }, null, 2),
);
