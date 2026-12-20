// 冒险者公会 / 英雄派遣测试：
//   16300(social)+16301/02/03/04/06/07/09(battle) 主路径与补齐协议；
//   真实 codec/config/dispatcher/store：任务生成、英雄派出、条件/消耗校验、
//   完成领奖、自动派遣、加速完成、刷新成本、每日重置、红点与推送。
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
import { ensureCore, CURRENCY_NAMES } from "../../src/systems/core/state.js";
import battle from "../../src/systems/battle/index.js";
import social from "../../src/systems/social/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const gameRoot = path.resolve(process.env.XK_ROOT || path.resolve(__dirname, "../../../.."));
const protoPath = path.join(gameRoot, "_meta", "xkpro.decoded.json");

test("systems/battle-travel: 16300 列表/16301 派出/16302 领奖/16309 自动派遣", async (t) => {
  const protocol = loadProtocol(protoPath);
  const config = await loadConfigs(gameRoot);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-travel-"));
  t.after(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ } });
  const logs = [];
  const log = (m) => logs.push(String(m));
  const store = createStore({ dataDir, log });
  const account = store.getOrCreateAccount("u-travel", { channel: "local" });
  const player = store.createPlayer("u-travel", { name: "派遣测试", sex: 1 });
  const dispatch = createDispatcher({ protocol, store, config, log });
  await battle.register(dispatch, { store, config, protocol, log });
  await social.register(dispatch, { store, config, protocol, log });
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
  const core = ensureCore(player, config).core;
  const heroId = core.heroes.list[0].i2d;
  const nowSec = () => Math.floor(Date.now() / 1000);
  const stateTasks = () => player.state.social.travel.tasks;
  const eligible = (tasks, pick = 0) => tasks
    .filter((task) => task.f2i3nish === 0 && Number(task.r2a3re_id) <= 3)
    .sort((a, b) => Number(a.r2a3re_id) - Number(b.r2a3re_id) || a.i2d - b.i2d)[pick];
  const finishTask = (id) => {
    const task = stateTasks().find((x) => x.i2d === id);
    task.f2i3nish = nowSec() - 1;
    return task;
  };

  await t.test("16300 首次读取：6 个任务字段完整、已持久化；线索不足时拒绝派出", async () => {
    const r = await call(16300);
    assert.ok(r.res);
    assert.equal(r.res.l2i3st.length, 6);
    assert.equal(r.res.m2a3x_num, 18000);
    assert.equal(r.res.f2a3me_lev, 1);
    for (const task of r.res.l2i3st) {
      assert.ok(task.i2d > 0);
      assert.ok(task.b2a3se_id > 0);
      assert.ok(task.r2a3re_id >= 1 && task.r2a3re_id <= 6);
      assert.ok(Array.isArray(task.c2o3nds));
      assert.ok(Array.isArray(task.r2e3ward));
      assert.ok(task.m2a3x_num >= 1);
    }
    assert.ok(player.state.social.travel.tasks.length === 6);
    core.currency.t2r3avel_value = 0;
    const target = eligible(r.res.l2i3st);
    assert.ok(target, "应存在可被初始英雄满足的低稀有度任务");
    const poor = await call(16301, { i2d: target.i2d, h2e3ro_list: [{ h2e3ro_id: heroId }] });
    assert.equal(poor.res.c2o3de, 0);
    assert.match(poor.res.m2s3g, /线索点不足/);
    const none = await call(16301, { i2d: target.i2d, h2e3ro_list: [] });
    assert.equal(none.res.c2o3de, 0);
    assert.match(none.res.m2s3g, /没选择英雄/);
  });

  await t.test("16301 派出→任务进行中→16302 未到期拒绝→到期领奖并释放英雄", async () => {
    core.currency.t2r3avel_value = 10000;
    const task = eligible(stateTasks());
    assert.ok(task);
    const before = core.currency.t2r3avel_value;
    const sent = await call(16301, { i2d: task.i2d, h2e3ro_list: [{ h2e3ro_id: heroId }] });
    assert.equal(sent.res.c2o3de, 1, JSON.stringify(sent.res));
    assert.equal(sent.res.i2d, task.i2d);
    assert.equal(sent.res.h2e3ro_list[0].h2e3ro_id, heroId);
    assert.ok(sent.res.f2i3nish > nowSec());
    assert.equal(core.currency.t2r3avel_value, before - 2000, "消耗线索点 {5,2000}");
    assert.equal(stateTasks().find((x) => x.i2d === task.i2d).h2e3ro_list[0].h2e3ro_id, heroId);
    const early = await call(16302, { l2i3st: [{ i2d: task.i2d }] });
    assert.equal(early.res.c2o3de, 0, "未到期不能领奖");
    finishTask(task.i2d);
    const rewardBefore = JSON.stringify({ cur: core.currency, bag: core.bag.items });
    const claim = await call(16302, { l2i3st: [{ i2d: task.i2d }] });
    assert.equal(claim.res.c2o3de, 1, JSON.stringify(claim.res));
    assert.deepEqual(claim.res.l2i3st, [{ i2d: task.i2d }]);
    assert.ok(!stateTasks().some((x) => x.i2d === task.i2d));
    assert.notEqual(JSON.stringify({ cur: core.currency, bag: core.bag.items }), rewardBefore, "应发放任务奖励");
    const again = await call(16302, { l2i3st: [{ i2d: task.i2d }] });
    assert.equal(again.res.c2o3de, 0, "重复领奖失败");
  });

  await t.test("16309 自动派遣 sign=1/0：自动选英雄、扣线索点、写完成时间、回显 sign", async () => {
    for (const sign of [1, 0]) {
      const task = eligible(stateTasks());
      assert.ok(task, `sign=${sign} 需要可派遣任务`);
      const before = core.currency.t2r3avel_value;
      const r = await call(16309, { i2d: task.i2d, sign });
      assert.equal(r.res.c2o3de, 1, JSON.stringify(r.res));
      assert.equal(r.res.i2d, task.i2d);
      assert.equal(r.res.sign, sign);
      assert.ok(r.res.f2i3nish > nowSec());
      assert.equal(core.currency.t2r3avel_value, before - 2000);
      const stored = stateTasks().find((x) => x.i2d === task.i2d);
      assert.ok(stored.h2e3ro_list.length >= 1, "应自动写入满足条件的英雄");
      const repeat = await call(16309, { i2d: task.i2d, sign });
      assert.equal(repeat.res.c2o3de, 0, "已派出任务不能重复自动派遣");
      finishTask(task.i2d);
      const claimed = await call(16302, { l2i3st: [{ i2d: task.i2d }] });
      assert.equal(claimed.res.c2o3de, 1);
    }
    // 已派出任务不能重复自动派遣
    const task = eligible(stateTasks());
    if (task) {
      const first = await call(16309, { i2d: task.i2d, sign: 1 });
      assert.equal(first.res.c2o3de, 1);
      const second = await call(16309, { i2d: task.i2d, sign: 1 });
      assert.equal(second.res.c2o3de, 0);
    }
    assert.ok(!logs.some((m) => m.includes("handler error")), logs.join("\n"));
  });
});

test("systems/battle-travel: 16303 加速/16304 刷新/16306 红点/16307 自动开关 + 推送", async (t) => {
  const protocol = loadProtocol(protoPath);
  const config = await loadConfigs(gameRoot);
  const travelCfg = config.get("t4r5avel_cfg");
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-travel-extra-"));
  t.after(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ } });
  const logs = [];
  const log = (m) => logs.push(String(m));
  const store = createStore({ dataDir, log });
  const account = store.getOrCreateAccount("u-travel-extra", { channel: "local" });
  const player = store.createPlayer("u-travel-extra", { name: "派遣补测", sex: 1 });
  const dispatch = createDispatcher({ protocol, store, config, log });
  await battle.register(dispatch, { store, config, protocol, log });
  await social.register(dispatch, { store, config, protocol, log });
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
  const core = ensureCore(player, config).core;
  const nowSec = () => Math.floor(Date.now() / 1000);
  const stateTasks = () => player.state.social.travel.tasks;
  const travelState = () => player.state.social.travel;
  const bagCountOf = (baseId) => core.bag.items
    .filter((it) => Number(it.b2a3se_id) === baseId)
    .reduce((sum, it) => sum + Number(it.n2u3m), 0);
  const bagSnapshot = () => {
    const out = {};
    for (const it of core.bag.items) {
      const id = Number(it.b2a3se_id);
      out[id] = (out[id] || 0) + Number(it.n2u3m);
    }
    return out;
  };
  const eligible = (pick = 0) => stateTasks()
    .filter((task) => task.f2i3nish === 0 && Number(task.r2a3re_id) <= 3)
    .sort((a, b) => Number(a.r2a3re_id) - Number(b.r2a3re_id) || a.i2d - b.i2d)[pick];

  await t.test("16307 自动派遣开关：0/1 切换并持久化", async () => {
    const first = await call(16300);
    assert.equal(first.res.i2s3_auto, 0);
    assert.equal(first.res.f2r3ee_times, 2);
    assert.equal(first.res.f2l3ush_times, 0);
    let r = await call(16307);
    assert.equal(r.res.c2o3de, 1);
    assert.equal(r.res.i2s3_auto, 1);
    assert.equal(travelState().i2s3_auto, 1);
    r = await call(16307);
    assert.equal(r.res.c2o3de, 1);
    assert.equal(r.res.i2s3_auto, 0);
    assert.equal(travelState().i2s3_auto, 0);
  });

  await t.test("16306 红点：完成/线索点/溢出 与 16308 溢出推送", async () => {
    let r = await call(16306);
    assert.equal(r.res.r2e3d_dot, 0);
    core.currency.t2r3avel_value = 19000;
    r = await call(16306);
    assert.equal(r.res.r2e3d_dot, 1, "线索点>=2000 红点");
    assert.equal(core.currency.t2r3avel_value, 18000, "超出 18000 的部分进入溢出");
    assert.equal(travelState().o2v3erflow, 1000);
    const overflowPush = r.all.find((x) => x.id === 16308);
    assert.ok(overflowPush, "溢出变化应推送 16308");
    assert.equal(overflowPush.decoded.s2e3c, 1000);
  });

  await t.test("16304 刷新：免费次数、刷新卷、星钻档位与保留在途任务", async () => {
    travelState().o2v3erflow = 0;
    core.currency.t2r3avel_value = 10000;
    const oldIds = new Set(stateTasks().map((task) => task.i2d));
    let r = await call(16304);
    assert.equal(r.res.c2o3de, 1, JSON.stringify(r.res));
    assert.equal(travelState().f2r3ee_times, 1, "优先使用免费次数");
    assert.equal(travelState().f2l3ush_times, 0);
    assert.equal(stateTasks().length, 6);
    assert.ok(stateTasks().every((task) => !oldIds.has(task.i2d)), "空闲任务应被替换");
    const listPush = r.all.find((x) => x.id === 16300);
    assert.ok(listPush, "刷新成功应推送 16300 新列表");
    assert.equal(listPush.decoded.l2i3st.length, 6);

    travelState().f2r3ee_times = 0;
    const itemsBefore = bagCountOf(20130100);
    assert.ok(itemsBefore > 0);
    const goldBeforeItem = core.currency.g2o3ld;
    r = await call(16304);
    assert.equal(r.res.c2o3de, 1, JSON.stringify(r.res));
    assert.equal(bagCountOf(20130100), itemsBefore - 1, "免费次数用尽后消耗刷新卷");
    assert.equal(core.currency.g2o3ld, goldBeforeItem, "消耗刷新卷时不扣星钻");
    assert.equal(travelState().f2l3ush_times, 0);

    core.bag.items = core.bag.items.filter((it) => Number(it.b2a3se_id) !== 20130100);
    const goldBefore = core.currency.g2o3ld;
    const flushBefore = travelState().f2l3ush_times;
    r = await call(16304);
    assert.equal(r.res.c2o3de, 1, JSON.stringify(r.res));
    assert.equal(core.currency.g2o3ld, goldBefore - 30, "付费刷新消耗 {1,30} 星钻");
    assert.equal(travelState().f2l3ush_times, flushBefore + 1);

    // 保留在途任务
    travelState().f2r3ee_times = 1;
    core.currency.t2r3avel_value = 10000;
    const target = eligible();
    assert.ok(target);
    const sent = await call(16309, { i2d: target.i2d, sign: 0 });
    assert.equal(sent.res.c2o3de, 1, JSON.stringify(sent.res));
    const working = travelState().tasks.find((task) => task.i2d === target.i2d);
    const finish = working.f2i3nish;
    r = await call(16304);
    assert.equal(r.res.c2o3de, 1, JSON.stringify(r.res));
    const kept = travelState().tasks.find((task) => task.i2d === target.i2d);
    assert.ok(kept, "在途任务刷新后仍应保留");
    assert.equal(kept.f2i3nish, finish);
    assert.equal(travelState().f2r3ee_times, 0);
    // 清理：把在途任务标记完成并移除，避免影响后续加速用例
    working.f2i3nish = nowSec() - 1;
    const claimed = await call(16302, { l2i3st: [{ i2d: target.i2d }] });
    assert.equal(claimed.res.c2o3de, 1, JSON.stringify(claimed.res));
  });

  await t.test("每日重置：免费刷新次数回到 2、付费计数归零；付费刷新上限", async () => {
    const tr = travelState();
    tr.day = "2000-01-01";
    tr.f2r3ee_times = 0;
    tr.f2l3ush_times = 5;
    const r = await call(16300);
    assert.equal(r.res.f2r3ee_times, 2);
    assert.equal(r.res.f2l3ush_times, 0);
    assert.notEqual(tr.day, "2000-01-01");

    tr.f2r3ee_times = 0;
    tr.f2l3ush_times = 999;
    core.bag.items = core.bag.items.filter((it) => Number(it.b2a3se_id) !== 20130100);
    const capped = await call(16304);
    assert.equal(capped.res.c2o3de, 0);
    assert.match(capped.res.m2s3g, /上限/);
    tr.f2l3ush_times = 0;
  });

  await t.test("16303 加速完成：按剩余时间扣星钻、发奖、移除任务、重复失败", async () => {
    core.currency.t2r3avel_value = 10000;
    const idle = stateTasks().find((task) => task.f2i3nish === 0);
    assert.ok(idle);
    let r = await call(16303, { i2d: idle.i2d });
    assert.equal(r.res.c2o3de, 0);
    assert.match(r.res.m2s3g, /未派出/);

    const target = eligible();
    assert.ok(target);
    const sent = await call(16309, { i2d: target.i2d, sign: 0 });
    assert.equal(sent.res.c2o3de, 1, JSON.stringify(sent.res));
    const working = travelState().tasks.find((task) => task.i2d === target.i2d);
    const remaining = working.f2i3nish - nowSec();
    const row = Object.values(travelCfg["5"]).find(
      (cfgRow) => remaining >= Number(cfgRow.m2i3n_sec) && remaining <= Number(cfgRow.m2a3x_sec),
    );
    assert.ok(row, `剩余 ${remaining}s 应能匹配加速档位`);
    const costMatch = String(row.l2o3ss).match(/\{1,(\d+)\}/);
    const cost = Number(costMatch[1]);
    const curBefore = { ...core.currency };
    const bagBefore = bagSnapshot();
    const rewards = working.r2e3ward.map((x) => ({ id: Number(x.b2a3se_id), num: Number(x.n2u3m) }));
    r = await call(16303, { i2d: target.i2d });
    assert.equal(r.res.c2o3de, 1, JSON.stringify(r.res));
    assert.equal(r.res.i2d, target.i2d);
    assert.ok(!travelState().tasks.some((task) => task.i2d === target.i2d), "加速后任务移除");
    const expectedCur = { ...curBefore };
    const expectedBag = { ...bagBefore };
    expectedCur[CURRENCY_NAMES[1]] = Number(expectedCur[CURRENCY_NAMES[1]] || 0) - cost;
    for (const reward of rewards) {
      const curName = CURRENCY_NAMES[reward.id];
      if (curName) {
        expectedCur[curName] = Number(expectedCur[curName] || 0) + reward.num;
      } else {
        expectedBag[reward.id] = Number(expectedBag[reward.id] || 0) + reward.num;
      }
    }
    for (const name of Object.keys(expectedCur)) {
      assert.equal(core.currency[name], expectedCur[name], `货币 ${name} 应按消耗+奖励变化`);
    }
    for (const [id, count] of Object.entries(expectedBag)) {
      assert.equal(bagCountOf(Number(id)), count, `物品 ${id} 应按奖励变化`);
    }
    const repeat = await call(16303, { i2d: target.i2d });
    assert.equal(repeat.res.c2o3de, 0);
    assert.match(repeat.res.m2s3g, /任务不存在/);
  });

  await t.test("完成任务释放英雄并推送 16310；16306 查询红点", async () => {
    core.currency.t2r3avel_value = 10000;
    const target = eligible();
    assert.ok(target);
    const sent = await call(16309, { i2d: target.i2d, sign: 0 });
    assert.equal(sent.res.c2o3de, 1, JSON.stringify(sent.res));
    const working = travelState().tasks.find((task) => task.i2d === target.i2d);
    assert.ok(working.h2e3ro_list.length > 0);
    working.f2i3nish = nowSec() - 1;
    const r = await call(16306);
    assert.equal(r.res.r2e3d_dot, 1);
    const push = r.all.find((x) => x.id === 16310);
    assert.ok(push, "任务到期应推送 16310 释放英雄");
    assert.equal(push.decoded.i2d, target.i2d);
    assert.equal(working.h2e3ro_list.length, 0);
    assert.ok(!logs.some((m) => m.includes("handler error")), logs.join("\n"));
  });
});
