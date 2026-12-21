// 主线冒险（16000/16001/16002/16003/16004/16005/16006/16020/16021/16022/16400/16401/16402）
// 真实 codec + 真实 config + 临时 dataDir + 临时 store/dispatcher。
//
// 运行：
//   cd private-server
//   node --test test/systems/mainline.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadProtocol, encodeFields, decodeFields } from "../../src/codec/index.js";
import { loadConfigs } from "../../src/config/index.js";
import { createStore } from "../../src/storage/index.js";
import { createDispatcher } from "../../src/systems/dispatch.js";
import core from "../../src/systems/core/index.js";
import battle from "../../src/systems/battle/index.js";
import social from "../../src/systems/social/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, "../..");
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(SERVER_ROOT, "..", ".."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");

test("systems/mainline: 主线冒险状态/战斗结算/章节/分支/挂机", async (t) => {
  const protocol = loadProtocol(PROTO_PATH);
  const config = await loadConfigs(PROJECT_ROOT);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-mainline-test-"));
  t.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });
  const logs = [];
  const log = (message) => logs.push(String(message));
  const store = createStore({ dataDir, log });
  const dispatch = createDispatcher({ protocol, store, config, log });
  await core.register(dispatch, { store, config, protocol, log });
  await battle.register(dispatch, { store, config, protocol, log });
  await social.register(dispatch, { store, config, protocol, log });
  const player = store.createPlayer("mainline-test-uid", { name: "主线测试", sex: 1 });
  const account = store.getAccount("mainline-test-uid");

  const sent = [];
  const session = {
    uid: String(player.uid),
    account,
    player,
    send(id, obj) {
      const fields = protocol.s1toc2.get(id);
      assert.ok(fields, `s1toc2 missing fields for id ${id}`);
      const bytes = encodeFields(fields, obj);
      const decoded = decodeFields(fields, bytes);
      sent.push({ id, obj, decoded, bytes });
    },
  };
  async function call(id, data = {}) {
    sent.length = 0;
    await dispatch.handle(session, id, data || {});
    const response = sent.find((m) => m.id === id) || null;
    assert.ok(response, `id ${id} produced no response`);
    return { response, decoded: response.decoded, pushes: sent.filter((m) => m.id !== id), all: sent.slice() };
  }
  function assertNoHandlerErrors(dp = dispatch, lines = logs) {
    for (const [id, st] of dp.stats) {
      assert.equal(st.errors, 0, `handler ${id} had ${st.errors} errors`);
    }
    assert.ok(!lines.some((line) => line.includes("handler error")), `dispatch logged errors: ${lines.join("\n")}`);
  }

  await t.test("16000 主线初始状态：官服空状态且包含 dynamic 字段", async () => {
    const r = await call(16000);
    assert.equal(r.decoded.g2u3ard_id, 0);
    assert.equal(r.decoded.c2i3ty_id, 1);
    assert.equal(r.decoded.c2h3apter_id, 0);
    assert.deepEqual(r.decoded.t2a3sk, []);
    assert.deepEqual(r.decoded.r2e3ward, []);
    assert.equal(r.decoded.b2u3y_times, 0);
    assert.equal(r.decoded.s2e3conds, 0);
    assert.equal(player.state.battle.mainline.guard, 0);
  });

  await t.test("16001 逐关 101001..101005：推送 16002 结算并推进任务/引导", async () => {
    let refreshed = false;
    for (const guardId of [101001, 101002, 101003, 101004, 101005]) {
      const r = await call(16001, { g2u3ard_id: guardId });
      assert.equal(r.all[0].id, 16001, "16001 回应应先于 30001/16002 推送");
      assert.equal(r.decoded.c2o3de, 1);
      assert.equal(r.decoded.g2u3ard_id, guardId);
      const warPush = r.pushes.find((m) => m.id === 30001);
      assert.ok(warPush, `16001 guard ${guardId} 应主动推送 30001 启动战斗动画`);
      assert.equal(warPush.decoded.b2a3ttle_type, 1);
      assert.equal(warPush.decoded.m2a3pid, 101);
      assert.equal(warPush.decoded.p2l3ayers.length, 2);
      assert.ok(warPush.decoded.r2d3infos.length >= 1);
      assert.ok(warPush.decoded.p2l3ayers.every((pl) => pl.h2e3ros.length >= 1 && pl.h2e3ros.every((h) => h.m2t3ype === 1)));
      assert.ok(r.pushes.findIndex((m) => m.id === 30001) < r.pushes.findIndex((m) => m.id === 16002), "30001 应先于 16002 结算排队");
      const push = r.pushes.find((m) => m.id === 16002);
      assert.ok(push, `16001 guard ${guardId} 应主动推送 16002`);
      assert.equal(push.decoded.g2u3ard, guardId);
      assert.equal(push.decoded.r2e3sult, 1);
      assert.ok(push.decoded.r2e3ward.length > 0, "16002 应携带 guard 奖励");
      assert.ok(push.decoded.l2e3v >= push.decoded.old_l2e3v);
      const infoIdx = r.pushes.findIndex((m) => m.id === 11101);
      assert.ok(infoIdx >= 0, `16001 guard ${guardId} 应推送 11101 同步等级与经验`);
      assert.equal(r.pushes[infoIdx].decoded.l2e3v, push.decoded.l2e3v);
      assert.ok(r.pushes.findIndex((m) => m.id === 16002) < infoIdx, "11101 应在 16002 后推送");
      const lvIdx = r.pushes.findIndex((m) => m.id === 11112);
      if (push.decoded.l2e3v > push.decoded.old_l2e3v) {
        assert.ok(lvIdx >= 0, `16001 guard ${guardId} 升级时应推送 11112`);
        assert.equal(r.pushes[lvIdx].decoded.l2e3v, push.decoded.l2e3v);
        assert.ok(infoIdx < lvIdx, "11112 应在 11101 后推送");
      } else {
        assert.equal(lvIdx, -1, `16001 guard ${guardId} 未升级时不应推送 11112`);
      }
      assert.ok(push.decoded.r2e3play_id);
      assert.equal(player.state.battle.mainline.guard, guardId);
      assert.equal((await call(16000)).decoded.g2u3ard_id, guardId);
      // 通关会推进主线 type=1，任务/引导刷新应有推送（16500/16030/16010 均在实现中）。
      if (r.pushes.some((m) => [16030, 16010, 16500].includes(m.id))) refreshed = true;
    }
    assert.ok(refreshed, "通关后应至少有一次任务/引导刷新推送");
    // 非下一关拒绝
    const wrong = await call(16001, { g2u3ard_id: 101001 });
    assert.equal(wrong.decoded.c2o3de, 0);
  });

  await t.test("16003/16006 领奖：幂等，16000 实时返回已领列表", async () => {
    const first = await call(16003, { g2u3ard_id: 101002 });
    assert.equal(first.decoded.c2o3de, 1);
    assert.equal(first.decoded.g2u3ard_id, 101002);
    assert.ok(first.pushes.some((m) => m.id === 11101), "16003 领奖应推送 11101 同步状态");
    const again = await call(16003, { g2u3ard_id: 101002 });
    assert.equal(again.decoded.c2o3de, 0);
    const view1 = await call(16000);
    assert.deepEqual(view1.decoded.r2e3ward, [{ g2u3ard: 101002 }]);

    const batch = await call(16006, { l2i3st: [{ g2u3ard_id: 101003 }, { g2u3ard_id: 101005 }] });
    assert.equal(batch.decoded.c2o3de, 1);
    assert.deepEqual(batch.decoded.l2i3st.map((x) => x.g2u3ard_id).sort(), [101003, 101005]);
    const batchAgain = await call(16006, { l2i3st: [{ g2u3ard_id: 101003 }, { g2u3ard_id: 101005 }] });
    assert.equal(batchAgain.decoded.c2o3de, 0);
    assert.deepEqual(batchAgain.decoded.l2i3st, []);
    const view2 = await call(16000);
    assert.deepEqual(view2.decoded.r2e3ward.map((x) => x.g2u3ard).sort(), [101002, 101003, 101005]);
  });

  await t.test("16005 章节完成：需要全章通关；成功后 16000 章节前进且幂等回 0", async () => {
    const r = await call(16005, { c2h3apter_id: 1 });
    assert.equal(r.decoded.c2o3de, 1);
    assert.equal(player.state.battle.mainline.chapter, 1);
    assert.equal((await call(16000)).decoded.c2h3apter_id, 1);
    const again = await call(16005, { c2h3apter_id: 1 });
    assert.equal(again.decoded.c2o3de, 0);
  });

  await t.test("guide-engine 主关卡条件：16010 随 guard 进度触发 100280→100290", async () => {
    const guideRows = config.get("g4u5ide_cfg")["1"];
    const rows = Object.values(guideRows).filter((row) => row && toNumber(row.i2d) < 100280);
    if (!player.state.battle) player.state.battle = {};
    if (!player.state.battle.guides) player.state.battle.guides = {};
    if (!player.state.battle.guides.completed) player.state.battle.guides.completed = {};
    for (const row of rows) player.state.battle.guides.completed[String(row.i2d)] = 1;

    const savedGuard = player.state.battle.mainline.guard;
    player.state.battle.mainline.guard = 0;
    const blocked = await call(16010);
    assert.deepEqual(blocked.decoded.t2r3igger_list, [], "guard=0 不应触发 100280");
    player.state.battle.mainline.guard = savedGuard;
    const unlocked = await call(16010);
    assert.deepEqual(unlocked.decoded.t2r3igger_list, [{ i2d: 100280 }]);

    const finish = await call(16011, { i2d: 100280 });
    assert.equal(finish.decoded.c2o3de, 1);
    const next = finish.pushes.find((m) => m.id === 16010);
    assert.ok(next, "完成 100280 应推送下一引导");
    assert.deepEqual(next.decoded.t2r3igger_list, [{ i2d: 100290 }]);
  });

  await t.test("16020 当前分支为空，16021/16022 无配置时返回不存在", async () => {
    assert.equal(dispatch.handlers.has(16013), false, "16013 客户端仅作为文案 key，不注册");
    const list = await call(16020);
    assert.deepEqual(list.decoded.l2i3st, []);
    const a = await call(16021, { b2r3anch_id: 1, t2a3sk_id: 1001 });
    assert.equal(a.decoded.c2o3de, 0);
    const b = await call(16022, { b2r3anch_id: 1, t2a3sk_id: 1001 });
    assert.equal(b.decoded.c2o3de, 0);
  });

  await t.test("16004 城市交互：返回当前城市和任务列表", async () => {
    const r = await call(16004);
    assert.equal(r.decoded.c2o3de, 1);
    assert.equal(r.decoded.c2i3ty_id, 1);
    assert.deepEqual(r.decoded.t2a3sk, []);
  });

  await t.test("16400/16401/16402 挂机：读取、领取、快速挂机（临时状态可推进）", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    player.state.battle.mainline.hangUp.gainTime = nowSec - 3600;
    const read = await call(16400);
    assert.ok(read.decoded.s2u3m_goods.length > 0, "一小时挂机应产生收益");
    assert.equal(read.decoded.c2o3st_count.length, 3);
    assert.ok(read.decoded.m2a3x_time > 0);

    const claim = await call(16401);
    assert.equal(claim.decoded.c2o3de, 1);
    assert.ok(claim.pushes.some((m) => m.id === 11101), "16401 领取挂机收益应推送 11101");
    assert.ok(claim.decoded.g2o3ods.length > 0);
    assert.ok(claim.decoded.get_time > 0);
    const claimAgain = await call(16401);
    assert.equal(claimAgain.decoded.c2o3de, 0, "领完立即再领应无收益可领");

    const quick = await call(16402);
    assert.equal(quick.decoded.c2o3de, 1);
    assert.ok(quick.pushes.some((m) => m.id === 11101), "16402 快速挂机应推送 11101");
    assert.equal(quick.decoded.f2a3st_count, 1);
    assert.equal(quick.decoded.c2o3st_count.length, 3);
    assert.equal(quick.decoded.c2o3st_count.find((x) => x.t2y3pe === 1).c2o3unt, 1);
    assert.equal(quick.decoded.c2o3st_count.find((x) => x.t2y3pe === 2).c2o3unt, 0);
    assert.equal(quick.decoded.c2o3st_count.find((x) => x.t2y3pe === 3).c2o3unt, 0);
  });

  await t.test("16402 付费快速挂机：前 3 次免费不扣钻，后续按 h4a5ng_up_cfg[3] 扣除 50/100/200 g2o3ld", async () => {
    const startGold = 320;
    player.state.core.currency.g2o3ld = startGold;
    // 当前已免费使用 1 次，再免费使用 2 次，不扣星钻
    for (let expectedFree = 2; expectedFree <= 3; expectedFree++) {
      const r = await call(16402);
      assert.equal(r.decoded.c2o3de, 1);
      assert.equal(r.decoded.c2o3st_count.find((x) => x.t2y3pe === 1).c2o3unt, expectedFree);
      assert.equal(player.state.core.currency.g2o3ld, startGold, "免费次数不应扣星钻");
    }
    // 付费第 1 次扣 50（剩 270）
    const p1 = await call(16402);
    assert.equal(p1.decoded.c2o3de, 1);
    assert.equal(p1.decoded.c2o3st_count.find((x) => x.t2y3pe === 2).c2o3unt, 1);
    assert.equal(player.state.core.currency.g2o3ld, 270);
    // 付费第 2 次扣 100（剩 170）
    const p2 = await call(16402);
    assert.equal(p2.decoded.c2o3de, 1);
    assert.equal(p2.decoded.c2o3st_count.find((x) => x.t2y3pe === 2).c2o3unt, 2);
    assert.equal(player.state.core.currency.g2o3ld, 170);
    // 付费第 3 次需要 200，不足时失败且不扣钻、不加次数
    const p3Fail = await call(16402);
    assert.equal(p3Fail.decoded.c2o3de, 0);
    assert.equal(player.state.core.currency.g2o3ld, 170);
    assert.equal(player.state.battle.mainline.hangUp.paidUsed, 2);
    // 补足星钻后付费第 3 次成功扣 200（剩 0）
    player.state.core.currency.g2o3ld = 200;
    const p3 = await call(16402);
    assert.equal(p3.decoded.c2o3de, 1);
    assert.equal(p3.decoded.c2o3st_count.find((x) => x.t2y3pe === 2).c2o3unt, 3);
    assert.equal(player.state.core.currency.g2o3ld, 0);
    // 次数用尽后拒绝
    const p4 = await call(16402);
    assert.equal(p4.decoded.c2o3de, 0);
  });

  await t.test("分支配置存在时 16020/16021/16022 可读写（独立 fake 配置验证实现）", async () => {
    const baseGuardCfg = config.get("m4a5in_guard_cfg");
    const fakeConfig = {
      get(name) {
        if (name === "m4a5in_guard_cfg") {
          return {
            ...baseGuardCfg,
            "10": {
              "1": { b2r3anch_id: 1, t2a3sk_id: 1001, n2a3me: "测试分支" },
              "2": { b2r3anch_id: 1, t2a3sk_id: 1002, n2a3me: "测试分支2" },
            },
          };
        }
        return config.get(name);
      },
    };
    const dp = createDispatcher({ protocol, store, config: fakeConfig, log: (...a) => log(a.join(" ")) });
    await core.register(dp, { store, config: fakeConfig, protocol, log });
    await battle.register(dp, { store, config: fakeConfig, protocol, log });
    const s2 = {
      uid: String(player.uid),
      account,
      player,
      send(id, obj) {
        const fields = protocol.s1toc2.get(id);
        assert.ok(fields, `s1toc2 missing fields for id ${id}`);
        const bytes = encodeFields(fields, obj);
        sent.push({ id, obj, decoded: decodeFields(fields, bytes), bytes });
      },
    };
    const call2 = async (id, data = {}) => {
      sent.length = 0;
      await dp.handle(s2, id, data || {});
      const r = sent.find((m) => m.id === id);
      assert.ok(r, `id ${id} produced no response`);
      return r.decoded;
    };
    const list = await call2(16020);
    assert.equal(list.l2i3st.length, 1);
    assert.equal(list.l2i3st[0].b2r3anch_id, 1);
    assert.equal(list.l2i3st[0].t2a3sk_list.length, 2);
    assert.equal((await call2(16021, { b2r3anch_id: 1, t2a3sk_id: 1001 })).c2o3de, 1);
    assert.equal((await call2(16022, { b2r3anch_id: 1, t2a3sk_id: 1002 })).c2o3de, 1);
    const after = await call2(16020);
    const task1 = after.l2i3st[0].t2a3sk_list.find((x) => x.t2a3sk_id === 1001);
    const task2 = after.l2i3st[0].t2a3sk_list.find((x) => x.t2a3sk_id === 1002);
    assert.equal(task1.i2s3_done, 1);
    assert.equal(task2.b2u3y_times, 1);
    assertNoHandlerErrors(dp, logs);
  });

  await t.test("持久化：重新打开 store 后主线/章节/奖励/挂机状态仍在", () => {
    const store2 = createStore({ dataDir, log: () => {} });
    const p2 = store2.getPlayer(player.id);
    assert.ok(p2);
    const st = p2.state.battle.mainline;
    assert.equal(st.guard, 101005);
    assert.equal(st.chapter, 1);
    assert.deepEqual([...st.rewarded].sort(), [101002, 101003, 101005]);
    assert.ok(st.hangUp.gainTime > 0);
    assert.equal(st.hangUp.fastCount, 6);
    assert.equal(st.hangUp.freeUsed, 3);
    assert.equal(st.hangUp.paidUsed, 3);
  });

  assertNoHandlerErrors();
  t.diagnostic(`mainline logs=${logs.length} handlerErrors=0`);
});

function toNumber(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}
