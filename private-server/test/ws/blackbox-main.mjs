// 手工黑盒：对已启动的 private-server main.js 跑真实帧握手/登录/建角/进角/首轮。
// 用法：node test/ws/blackbox-main.mjs --port 9001 [--uid 100001]
// 仅依赖本目录 wire_client.mjs（自带真实帧格式）。
import { WireClient } from "./wire_client.mjs";

const arg = (k, d) => {
  const i = process.argv.indexOf("--" + k);
  return i > 0 ? process.argv[i + 1] : d;
};
const port = Number(arg("port", "9001"));
const uid = arg("uid", "9" + String(Date.now()).slice(-8));
const ver = "1.3.46";
const results = [];
const check = (name, ok, detail = "") => {
  results.push({ name, ok: !!ok });
  console.log(ok ? "PASS" : "FAIL", name, String(detail).slice(0, 300));
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const c = new WireClient({ port, log: (s) => console.log("  client:", s) });
try {
  await c.connect();
  const m06 = await c.waitFor(10006, 4000).catch(() => null);
  check("10006 首包 s2e3q=39 k2e3y=22", m06?.s2e3q === 39 && m06?.k2e3y === 22, JSON.stringify(m06));
  check("收到 10006 后 key 切到 22", c.key === 22, String(c.key));

  c.send(10002);
  const m02 = await c.waitFor(10002, 3000).catch(() => null);
  check("10002 心跳回 t2i3me", typeof m02?.t2i3me === "number" && m02.t2i3me > 0, JSON.stringify(m02));

  const j = {
    os: "windows",
    client_ori_version: ver,
    evtInfo: { share_id: 0, share_time: 0, is_new: 0 },
    client_id: "823",
    pid: "823",
    gid: "1023513",
    goodShow: 0,
    location: "local",
    username: "blackbox",
    timestamp: Date.now(),
  };
  c.send(10000, {
    p2l3atform: "1023513",
    s2e3rver_id: 1,
    a2c3count: uid,
    c2h3annel: "1023513_823",
    t2i3mestamp: Date.now(),
    t2o3ken: "local-token-" + uid,
    c2l3ient_ver: ver,
    j2s3on: JSON.stringify(j),
    c2o3okie: "",
  });
  const m00 = await c.waitFor(10000, 4000).catch(() => null);
  check("10000 登录 c2o3de=1 + 回包协议版本93", m00?.c2o3de === 1 && m00?.c2l3ient_ver === "93", JSON.stringify(m00)?.slice(0, 200));
  check("10000 返回角色列表/cookie/open_time", Array.isArray(m00?.p2l3ayer_list) && typeof m00?.c2o3okie === "string" && m00?.open_time > 0, JSON.stringify(m00)?.slice(0, 200));

  let roleId = m00?.p2l3ayer_list?.[0]?.p2l3ayer_id;
  if (!roleId) {
    c.send(10004);
    const m04 = await c.waitFor(10004, 4000).catch(() => null);
    check("10004 创建角色 c2o3de=1 + int64 字符串 id", m04?.c2o3de === 1 && typeof m04?.p2l3ayer_id === "string" && /^-?\d+~\d+$/.test(m04.p2l3ayer_id), JSON.stringify(m04)?.slice(0, 200));
    roleId = m04?.p2l3ayer_id;
    if (m04) {
      c.send(11716, { n2a3me: "BlackBox", s2e3x: 1 });
      const m716 = await c.waitFor(11716, 4000).catch(() => null);
      check("11716 改名回包 c2o3de!=0", m716?.c2o3de !== 0 && m716?.n2a3me === "BlackBox", JSON.stringify(m716));
    }
  }

  c.send(10005, { p2l3ayer_id: roleId });
  const m05 = await c.waitFor(10005, 4000).catch(() => null);
  check("10005 进入角色 c2o3de!=0", m05 && m05.c2o3de !== 0, JSON.stringify(m05));
  const m03 = await c.waitFor(10003, 4000).catch(() => null);
  check("10005 成功后主动推送 10003(t2i3me/o2p3en_time)", m03 && typeof m03.t2i3me === "number" && typeof m03.o2p3en_time === "number", JSON.stringify(m03));

  // 其它协议交给 dispatch（core 尚未实现时为通用占位回包）
  c.send(10101);
  const m101 = await c.waitFor(10101, 4000).catch(() => null);
  check("其它 id 经 dispatch 回包(10101)", m101 !== null && typeof m101?.w2o3rld_lev === "number", JSON.stringify(m101));

  // 坏帧不断连
  c.sendRaw(Buffer.from([1, 2, 3]));
  await sleep(100);
  c.send(10002);
  const m02b = await c.waitFor(10002, 3000).catch(() => null);
  check("坏帧后心跳仍可用", typeof m02b?.t2i3me === "number" && m02b.t2i3me > 0, JSON.stringify(m02b));

  check("客户端无解包错误", c.decodeErrors.length === 0, c.decodeErrors.join("; "));
} catch (e) {
  console.log("EXCEPTION", e && e.stack ? e.stack : e);
  check("流程异常", false, String(e?.message || e));
} finally {
  c.close();
}
const bad = results.filter((r) => !r.ok);
console.log(bad.length ? `FAILED ${bad.length}/${results.length}` : `ALL_OK ${results.length}`);
process.exit(bad.length ? 1 : 0);
