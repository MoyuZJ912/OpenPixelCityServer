// 主城区域解锁 13324/13325/13326（group-assignment: core）真实测试：
// 真实 codec + 真实 config + 临时 dataDir/store + core.register + 真实 dispatcher。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadProtocol, encodeFields, decodeFields } from "../../src/codec/index.js";
import { createStore } from "../../src/storage/index.js";
import { createDispatcher } from "../../src/systems/dispatch.js";
import { loadConfigs } from "../../src/config/index.js";
import core from "../../src/systems/core/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../../..");
const gameRoot = path.resolve(process.env.XK_ROOT || path.resolve(projectRoot, ".."));

test("systems/core-area: 区域默认/解锁前置/奖励幂等/状态持久化", async (t) => {
  const protocol = loadProtocol(path.join(gameRoot, "_meta", "xkpro.decoded.json"));
  const config = await loadConfigs(gameRoot);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xkc-area-"));
  t.after(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ } });
  const logs = [];
  const log = (m) => logs.push(String(m));
  const store = createStore({ dataDir, log });
  const account = store.getOrCreateAccount("u-area", { channel: "local" });
  const player = store.createPlayer("u-area", { name: "区域测试", sex: 1 });
  const dispatch = createDispatcher({ protocol, store, config, log });
  await core.register(dispatch, { store, config, protocol, log });
  const session = {
    uid: account.uid,
    account,
    player,
    sent: [],
    send(rid, obj) {
      const fields = protocol.s1toc2.get(rid);
      assert.ok(fields, `response id ${rid} has no s1toc2 schema`);
      session.sent.push({ id: rid, decoded: decodeFields(fields, encodeFields(fields, obj)) });
    },
  };
  async function call(id, data = {}) {
    session.sent.length = 0;
    await dispatch.handle(session, id, data || {});
    const same = session.sent.filter((x) => x.id === id);
    return { res: same.length ? same[same.length - 1].decoded : null, all: session.sent.slice() };
  }
  const area = (res, id) => res.res.areas.find((a) => a.area_id === id);

  await t.test("13324 首包：仅返回未解锁区域（省略默认开放的区域1与主岛99，避免客户端误盖灰雾）", async () => {
    const r = await call(13324);
    assert.ok(r.res);
    assert.deepEqual(r.res.areas.map((a) => a.area_id), [2, 3, 4, 5]);
    assert.equal(area(r, 1), undefined);
    assert.equal(area(r, 99), undefined);
    assert.equal(area(r, 2).state, 1);
    assert.equal(area(r, 2).conds.length, 2);
    const req = Object.fromEntries(area(r, 2).conds.map((c) => [c.key, c.req_val]));
    assert.equal(req.city_lev, 5);
    assert.equal(req.main_guard, 105005);
    assert.ok(area(r, 2).conds.every((c) => c.is_finish === 0));
    assert.equal(area(r, 5).conds.find((c) => c.key === "main_guard").req_val, 120005);
    // 区域条件字段可完整 codec 往返
    assert.ok(r.all[0].decoded.areas.length > 0);
  });

  await t.test("13325 与 13324 同源；条件达成后 state=2", async () => {
    player.state.economy = player.state.economy || {};
    player.state.economy.officer = { level: 5, progress: {}, claimed: {} };
    player.state.battle = player.state.battle || {};
    player.state.battle.mainline = { guard: 105005 };
    const r = await call(13325);
    assert.equal(area(r, 2).state, 2);
    assert.ok(area(r, 2).conds.every((c) => c.is_finish === 1));
  });

  await t.test("13326 解锁：拒绝未达成、成功发奖、重复幂等、非法区域拒绝", async () => {
    const bad = await call(13326, { area_id: 3 });
    assert.equal(bad.res.c2o3de, 0);
    const invalid = await call(13326, { area_id: 77 });
    assert.equal(invalid.res.c2o3de, 0);
    // 确保 core 货币结构存在
    await call(11101);
    const goldBefore = player.state.core.currency.g2o3ld;
    const ok = await call(13326, { area_id: 2 });
    assert.equal(ok.res.c2o3de, 1, JSON.stringify(ok.res));
    assert.equal(ok.res.area_id, 2);
    assert.equal(player.state.battle.areas.unlocked["2"], 1);
    assert.equal(player.state.core.currency.g2o3ld, goldBefore + 500);
    const goldAfter = player.state.core.currency.g2o3ld;
    const again = await call(13326, { area_id: 2 });
    assert.equal(again.res.c2o3de, 1);
    assert.equal(player.state.core.currency.g2o3ld, goldAfter, "幂等不重复发奖");
    const mainIsland = await call(13326, { area_id: 99 });
    assert.equal(mainIsland.res.c2o3de, 1);
    assert.equal(player.state.core.currency.g2o3ld, goldAfter);
    const after = await call(13324);
    assert.deepEqual(after.res.areas.map((a) => a.area_id), [3, 4, 5]);
    assert.equal(area(after, 2), undefined, "已解锁区域应从 13324/13325 省略");
    assert.ok(!logs.some((m) => m.includes("handler error")), logs.join("\n"));
  });
});
