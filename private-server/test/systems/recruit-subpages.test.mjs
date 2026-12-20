// 主招募窗口子页：符文祈愿（12702/12703/12704/12708）与魔宠召唤
// （12705/12706/12707/12709）。真实协议/配置、临时 dataDir、真实 dispatcher。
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
import economy from "../../src/systems/economy/index.js";
import { ensureCore, bagCount, addBagItem } from "../../src/systems/core/state.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(__dirname, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");

test("systems/recruit: 主招募子页 12702-12709", async (t) => {
  const protocol = loadProtocol(PROTO_PATH);
  const config = await loadConfigs(PROJECT_ROOT);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-recruit-sub-test-"));
  t.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });
  const logs = [];
  const log = (message) => logs.push(String(message));
  const store = createStore({ dataDir, log });
  const dispatch = createDispatcher({ protocol, store, config, log });
  await economy.register(dispatch, { protocol, store, config, log });
  store.getOrCreateAccount("recruit-sub-uid", { channel: "local" });
  const player = store.createPlayer("recruit-sub-uid", { name: "子页测试", sex: 1 });
  const account = store.getAccount("recruit-sub-uid");
  const sent = [];
  const session = {
    uid: String(player.uid),
    account,
    player,
    send(id, obj) {
      const fields = protocol.s1toc2.get(id);
      assert.ok(fields, `s1toc2 missing fields for id ${id}`);
      const bytes = encodeFields(fields, obj);
      sent.push({ id, decoded: decodeFields(fields, bytes) });
    },
  };
  async function call(id, data = {}) {
    sent.length = 0;
    await dispatch.handle(session, id, data || {});
    const response = sent.find((m) => m.id === id);
    assert.ok(response, `id ${id} produced no response`);
    return { decoded: response.decoded, pushes: sent.filter((m) => m.id !== id), all: sent.slice() };
  }
  function noErrors() {
    for (const [id, st] of dispatch.stats) {
      assert.equal(st.errors, 0, `handler ${id} had ${st.errors} errors`);
    }
    assert.ok(!logs.some((line) => line.includes("handler error")), logs.join("\n"));
  }
  function core() {
    return ensureCore(player, config).core;
  }
  function currency(name) {
    return Number(core().currency[name] || 0);
  }
  function runeState() {
    return player.state.economy.recruit.rune.stages["1"];
  }
  function beastState() {
    return player.state.economy.recruit.beast.stages["1"];
  }

  // 先请求一次 12702，让 economy 桥接 core 背包/货币。
  const initialRune = await call(12702);

  await t.test("12702 符文祈愿初始列表：期数/保底/自选池/礼包", async () => {
    const r = initialRune.decoded;
    assert.equal(r.s2t3age, 1);
    assert.equal(r.e2n3d_sec, 0);
    assert.equal(r.f2r3ee_times, 0);
    assert.equal(r.t2i3mes, 0);
    assert.equal(r.limit_times, 120);
    assert.equal(r.p2o3ol.length, 13);
    assert.deepEqual(r.p2o3ol.slice(0, 3).map((x) => x.i2t3em_base_id), [90110401, 90110402, 90110404]);
    assert.deepEqual(r.i2t3em_list, []);
    assert.deepEqual(r.s2e3lect_list, []);
    const ids = r.l2i3st.map((x) => x.g2i3ft_id);
    assert.ok(ids.includes(9000), "应包含每日免费礼包 9000");
    assert.ok(ids.includes(9001), "应包含星钻礼包 9001");
    assert.ok(r.l2i3st.every((x) => x.b2u3y_times === 0));
  });

  await t.test("12708 自选传说符文：非法/超限拒绝，合法选择持久化", async () => {
    const badId = await call(12708, { i2t3em_list: [{ i2t3em_id: 17 }] });
    assert.equal(badId.decoded.c2o3de, 0);
    const tooMany = await call(12708, {
      i2t3em_list: [
        { i2t3em_id: 90110401 }, { i2t3em_id: 90110402 },
        { i2t3em_id: 90110404 }, { i2t3em_id: 90110405 },
      ],
    });
    assert.equal(tooMany.decoded.c2o3de, 0);
    const ok = await call(12708, {
      i2t3em_list: [{ i2t3em_id: 90110401 }, { i2t3em_id: 90110402 }],
    });
    assert.equal(ok.decoded.c2o3de, 1);
    assert.deepEqual(ok.decoded.i2t3em_list.map((x) => x.i2t3em_id), [90110401, 90110402]);
    const view = await call(12702);
    assert.deepEqual(view.decoded.s2e3lect_list.map((x) => x.i2t3em_id), [90110401, 90110402]);
    assert.deepEqual(view.decoded.i2t3em_list.map((x) => x.i2t3em_id), [90110401, 90110402]);
    noErrors();
  });

  await t.test("12703 单抽/十连：扣原初符文、发奖、进度、前10抽保底与背包推送", async () => {
    assert.ok(bagCount(core(), 20210300) >= 100, "初始应有 100 原初符文");
    const beforeCount = bagCount(core(), 20210300);
    const single = await call(12703, { t2i3mes: 1 });
    assert.equal(single.decoded.c2o3de, 1);
    assert.equal(single.decoded.t2i3mes, 1);
    assert.equal(bagCount(core(), 20210300), beforeCount - 1);
    assert.ok(single.decoded.reward.length >= 1);
    assert.ok(single.pushes.some((p) => p.id === 11303), "应推送 11303 背包变化");
    assert.ok(single.pushes.some((p) => p.id === 11101), "应推送 11101 玩家信息");
    for (const rw of single.decoded.reward) {
      assert.ok(rw.item_num > 0);
    }

    // 十连：扣 10 个原初符文，进度 +10，且前 10 抽至少 1 个 color>=3 的奖励
    const beforeTen = bagCount(core(), 20210300);
    const ten = await call(12703, { t2i3mes: 10 });
    assert.equal(ten.decoded.c2o3de, 1);
    assert.equal(ten.decoded.t2i3mes, 11);
    assert.equal(bagCount(core(), 20210300), beforeTen - 10);
    const poolRows = config.get("h4e5ro_star_lottery_cfg")["3"];
    const colors = new Map();
    for (const row of Object.values(poolRows)) {
      if (Number(row.s2t3age) === 1) colors.set(Number(row.i2t3em_id), Math.max(colors.get(Number(row.i2t3em_id)) || 0, Number(row.c2o3lor) || 0));
    }
    let redCount = 0;
    for (const rw of ten.decoded.reward) {
      if ((colors.get(Number(rw.item_id)) || 0) >= 3) redCount += rw.item_num;
    }
    assert.ok(redCount >= 1, "前 10 抽应至少出 1 个 color>=3 的符文");
    noErrors();
  });

  await t.test("12703 累计满 120 次必得自选传说符文；未选择时拒绝且不扣费", async () => {
    const st = runeState();
    const selected = st.selected.slice();
    st.progress = 115;
    const beforeCost = bagCount(core(), 20210300);
    const beforeSelected = new Map(selected.map((id) => [id, bagCount(core(), id)]));
    const hit = await call(12703, { t2i3mes: 10 });
    assert.equal(hit.decoded.c2o3de, 1);
    assert.equal(st.progress, 5, "达到 120 次保底后进度归零并继续累计剩余 5 抽");
    assert.equal(bagCount(core(), 20210300), beforeCost - 10);
    const hitSelected = selected.find((id) => (beforeSelected.get(id) || 0) < bagCount(core(), id));
    assert.ok(hitSelected, "保底应发放自选传说符文");
    assert.ok(hit.decoded.reward.some((rw) => rw.item_id === hitSelected), "响应 reward 应包含自选传说符文");

    st.progress = 115;
    st.selected = [];
    const beforeFail = bagCount(core(), 20210300);
    const fail = await call(12703, { t2i3mes: 10 });
    assert.equal(fail.decoded.c2o3de, 0);
    assert.equal(st.progress, 115, "失败不应推进进度");
    assert.equal(bagCount(core(), 20210300), beforeFail, "失败不应扣费");
    // 恢复自选，供后续测试使用
    st.selected = selected;
    noErrors();
  });

  await t.test("12704 符文旅礼包：免费/星钻扣费、限购、跨日重置、充值礼包拒绝", async () => {
    const free = await call(12704, { g2i3ft_id: 9000 });
    assert.equal(free.decoded.c2o3de, 1);
    assert.equal(free.decoded.b2u3y_times, 1);
    assert.ok(free.pushes.some((p) => p.id === 11311), "购买礼包应推送奖励提示 11311");
    assert.ok(free.pushes.some((p) => p.id === 11303), "购买礼包应推送 11303");
    const freeRewardBefore = bagCount(core(), 20210300);
    const soldOut = await call(12704, { g2i3ft_id: 9000 });
    assert.equal(soldOut.decoded.c2o3de, 0);
    assert.equal(bagCount(core(), 20210300), freeRewardBefore);

    const beforeDiamond = currency("g2o3ld");
    const beforeRune = bagCount(core(), 20210300);
    const diamond = await call(12704, { g2i3ft_id: 9001 });
    assert.equal(diamond.decoded.c2o3de, 1);
    assert.equal(currency("g2o3ld"), beforeDiamond - 300);
    assert.equal(bagCount(core(), 20210300), beforeRune + 1);

    const charge = await call(12704, { g2i3ft_id: 9002 });
    assert.equal(charge.decoded.c2o3de, 0, "充值礼包不应被 12704 免费发放");
    assert.equal(charge.decoded.m2s3g.includes("充值"), true);

    // 跨日：每日礼包次数清零，活动限购（充值礼包）不在 12704 路径验证；
    // 这里验证每日礼包 9000/9001 重新可买。
    runeState().day = "2000-01-01";
    for (const entry of Object.values(runeState().gifts)) entry.day = "2000-01-01";
    const view = await call(12702);
    const g9000 = view.decoded.l2i3st.find((x) => x.g2i3ft_id === 9000);
    const g9001 = view.decoded.l2i3st.find((x) => x.g2i3ft_id === 9001);
    assert.equal(g9000.b2u3y_times, 0);
    assert.equal(g9001.b2u3y_times, 0);
    noErrors();
  });

  await t.test("12703 货币不足失败且不推进进度", async () => {
    const st = runeState();
    st.progress = 3;
    st.selected = [90110401];
    const c = core();
    c.bag.items = c.bag.items.filter((it) => Number(it.b2a3se_id) !== 20210300);
    const r = await call(12703, { t2i3mes: 1 });
    assert.equal(r.decoded.c2o3de, 0);
    assert.equal(st.progress, 3);
    addBagItem(c, 20210300, 50, config, { allowOverflow: true });
    noErrors();
  });

  await t.test("12705 魔宠召唤初始列表：期数/幸运值/UP/礼包", async () => {
    const r = await call(12705);
    assert.equal(r.decoded.s2t3age, 1);
    assert.equal(r.decoded.l2u3cky, 0);
    assert.equal(r.decoded.p2o3s, 0);
    assert.equal(r.decoded.e2n3d_sec, 0);
    const ids = r.decoded.l2i3st.map((x) => x.g2i3ft_id);
    assert.ok(ids.includes(8000));
    assert.ok(ids.includes(8002));
    const g8000 = r.decoded.l2i3st.find((x) => x.g2i3ft_id === 8000);
    const g8002 = r.decoded.l2i3st.find((x) => x.g2i3ft_id === 8002);
    assert.equal(g8000.r2e3set_type, 1, "免费每日礼包按每日限购");
    assert.equal(g8002.r2e3set_type, 2, "充值礼包按活动限购");
    assert.ok(g8002.c2h3arge_id > 0);
    assert.ok(g8000.r2e3ward.some((x) => x.i2t3em_id === 20210500));
  });

  await t.test("12709 选择UP魔宠：无效位置拒绝；12706 未选择/货币不足拒绝", async () => {
    const bad = await call(12709, { p2o3s: 99 });
    assert.equal(bad.decoded.c2o3de, 0);
    const noUp = await call(12706, { t2i3mes: 1 });
    assert.equal(noUp.decoded.c2o3de, 0);
    const ok = await call(12709, { p2o3s: 1 });
    assert.equal(ok.decoded.c2o3de, 1);
    assert.equal(ok.decoded.p2o3s, 1);
    assert.equal(beastState().pos, 1);

    const c = core();
    c.bag.items = c.bag.items.filter((it) => Number(it.b2a3se_id) !== 20210500);
    const beforeLucky = beastState().lucky;
    const noMoney = await call(12706, { t2i3mes: 1 });
    assert.equal(noMoney.decoded.c2o3de, 0);
    assert.equal(beastState().lucky, beforeLucky);
    addBagItem(c, 20210500, 200, config, { allowOverflow: true });
    noErrors();
  });

  await t.test("12706 单抽/十连：扣魔宠召唤石、幸运值、1000大奖、11311(type23)奖励推送", async () => {
    const beforeStone = bagCount(core(), 20210500);
    const single = await call(12706, { t2i3mes: 1 });
    assert.equal(single.decoded.c2o3de, 1);
    assert.equal(single.decoded.l2u3cky, 1);
    assert.equal(bagCount(core(), 20210500), beforeStone - 1);
    const notice = single.pushes.find((p) => p.id === 11311);
    assert.ok(notice, "12706 应推送 11311(type23) 奖励缓存");
    assert.equal(notice.decoded.t2y3pe, 23);
    assert.ok(notice.decoded.l2i3st.length >= 1);
    assert.ok(single.pushes.some((p) => p.id === 11303), "应推送 11303 背包变化");

    // 幸运值 995 + 十连：第 6 抽触发大奖（自选 UP 魔宠 50 碎片），幸运值归零后再 +4
    const st = beastState();
    st.lucky = 995;
    const beforeTen = bagCount(core(), 20210500);
    const ten = await call(12706, { t2i3mes: 10 });
    assert.equal(ten.decoded.c2o3de, 1);
    assert.equal(ten.decoded.l2u3cky, 4);
    assert.equal(bagCount(core(), 20210500), beforeTen - 10);
    const tenNotice = ten.pushes.find((p) => p.id === 11311);
    assert.ok(tenNotice);
    const big = tenNotice.decoded.l2i3st.find((x) => x.b2a3se_id === 110110301);
    const bigNum = Number(String(big && big.n2u3m).includes("~")
      ? String(big.n2u3m).split("~")[1]
      : (big && big.n2u3m) || 0);
    assert.ok(big && bigNum >= 50, "幸运值满应必出选中的 UP 魔宠大奖");
    noErrors();
  });

  await t.test("12707 魔宠礼包：免费/星钻扣费、限购、跨日重置、充值礼包拒绝", async () => {
    const beforeStone = bagCount(core(), 20210500);
    const free = await call(12707, { g2i3ft_id: 8000 });
    assert.equal(free.decoded.c2o3de, 1);
    assert.equal(free.decoded.b2u3y_times, 1);
    assert.equal(bagCount(core(), 20210500), beforeStone + 1);
    assert.ok(free.pushes.some((p) => p.id === 11311));
    const again = await call(12707, { g2i3ft_id: 8000 });
    assert.equal(again.decoded.c2o3de, 0);

    const beforeDiamond = currency("g2o3ld");
    const paid = await call(12707, { g2i3ft_id: 8001 });
    assert.equal(paid.decoded.c2o3de, 1);
    assert.equal(currency("g2o3ld"), beforeDiamond - 300);

    const charge = await call(12707, { g2i3ft_id: 8002 });
    assert.equal(charge.decoded.c2o3de, 0);

    beastState().day = "2000-01-01";
    if (beastState().gifts["8000"]) beastState().gifts["8000"].day = "2000-01-01";
    const list = await call(12705);
    const g8000 = list.decoded.l2i3st.find((x) => x.g2i3ft_id === 8000);
    assert.equal(g8000.b2u3y_times, 0, "每日礼包跨日重置");
    noErrors();
  });

  await t.test("12710 在当前客户端不可达：无注册且非本子页", async () => {
    assert.equal(dispatch.statusOf(12710), "stub");
    assert.equal(dispatch.handlers.has(12710), false);
    const row = dispatch.list().find((x) => x.id === 12710);
    assert.ok(row);
    assert.equal(row.status, "stub");
    // 其余子页均已注册为 implemented
    for (const id of [12702, 12703, 12704, 12705, 12706, 12707, 12708, 12709]) {
      assert.equal(dispatch.statusOf(id), "implemented", `id ${id} 应为 implemented`);
    }
  });

  noErrors();
});
