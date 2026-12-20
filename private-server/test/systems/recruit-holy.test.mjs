// 主招募窗口圣物子页：穹顶神殿 12720/12721/12722。真实协议/配置、临时 dataDir、
// 真实 dispatcher；12723 继续由 economy/wish.js 提供（只验证联调，不改 wish.js）。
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
import { ensureCore, bagCount, addBagItem, removeBagByBase } from "../../src/systems/core/state.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(__dirname, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");
const KEY_ID = 20210700;

function lcgNext(state) {
  return (Math.imul(Number(state) >>> 0, 1664525) + 1013904223) >>> 0;
}

test("systems/recruit: 圣物子页 12720-12722", async (t) => {
  const protocol = loadProtocol(PROTO_PATH);
  const config = await loadConfigs(PROJECT_ROOT);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-recruit-holy-test-"));
  t.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });
  const logs = [];
  const log = (message) => logs.push(String(message));
  const store = createStore({ dataDir, log });
  const dispatch = createDispatcher({ protocol, store, config, log });
  await economy.register(dispatch, { protocol, store, config, log });
  store.getOrCreateAccount("recruit-holy-uid", { channel: "local" });
  const player = store.createPlayer("recruit-holy-uid", { name: "圣物测试", sex: 1 });
  const account = store.getAccount("recruit-holy-uid");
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
  function holy() {
    return player.state.economy.holy;
  }
  const holyCfg = config.get("holy_goods_lottery_cfg");
  const redPool = String(holyCfg["2"]["1"].r2a3nd_pool)
    .split(",").map((x) => Number(x)).filter((x) => x > 0);
  const redPoolSet = new Set(redPool);

  // 先请求一次 12720，让 economy 桥接 core 背包/货币。
  const initial = await call(12720);

  await t.test("12720 初始列表：期数/保底档/礼包/心愿池", async () => {
    const r = initial.decoded;
    assert.equal(r.stage, 1);
    assert.equal(r.end_sec, 0);
    assert.equal(r.free_times, 0);
    assert.equal(r.times, 0);
    assert.equal(r.limit_times, 40);
    assert.deepEqual(r.select_list, []);
    assert.deepEqual(
      r.list.map((x) => x.g2i3ft_id ?? x.gift_id),
      [13001, 13002, 13008, 13003, 13004, 13005, 13006, 13007],
    );
    assert.ok(r.list.every((x) => x.buy_times === 0));
    assert.equal(redPool.length, 44, "红色圣物碎片池应为 44 个");
    assert.equal(redPool[0], 150110601);
    assert.equal(redPool[43], 150110644);
  });

  await t.test("12722 心愿圣物：空/非法/超限拒绝，合法选择持久化且重复提交幂等", async () => {
    const beforeKeys = bagCount(core(), KEY_ID);
    const empty = await call(12722, { item_list: [] });
    assert.equal(empty.decoded.code, 0);
    const invalid = await call(12722, { item_list: [{ item_id: 150110401 }] });
    assert.equal(invalid.decoded.code, 0);
    const tooMany = await call(12722, {
      item_list: [{ item_id: redPool[0] }, { item_id: redPool[1] }],
    });
    assert.equal(tooMany.decoded.code, 0);
    const ok = await call(12722, { item_list: [{ item_id: redPool[0] }] });
    assert.equal(ok.decoded.code, 1);
    assert.deepEqual(ok.decoded.item_list, [{ item_id: redPool[0] }]);
    const again = await call(12722, { item_list: [{ item_id: redPool[0] }] });
    assert.equal(again.decoded.code, 1, "重复选择同一心愿圣物应幂等");
    assert.equal(bagCount(core(), KEY_ID), beforeKeys, "选择不应扣费");
    const view = await call(12720);
    assert.deepEqual(view.decoded.select_list, [{ item_id: redPool[0] }]);
    assert.deepEqual(holy().select, [redPool[0]]);
  });

  await t.test("12721 单抽/十连：扣圣物秘钥、发奖、推送背包/玩家信息/奖励", async () => {
    // 先绕开随机红色与前十抽保底，观察普通抽的计费与推送。
    holy().tier = 0;
    holy().times = 0;
    holy().first_done = true;
    holy().first_used = 10;
    const before = bagCount(core(), KEY_ID);
    const single = await call(12721, { t2i3mes: 1 });
    assert.equal(single.decoded.code, 1);
    assert.equal(bagCount(core(), KEY_ID), before - 1);
    assert.ok(single.decoded.reward.length >= 1);
    for (const rw of single.decoded.reward) {
      assert.ok(rw.item_id > 0);
      assert.ok(rw.item_num > 0);
    }
    assert.ok(single.decoded.color >= 1);
    assert.ok(single.pushes.some((p) => p.id === 11101), "应推送 11101 玩家信息");
    assert.ok(single.pushes.some((p) => p.id === 11303), "应推送 11303 背包变化");
    const notice = single.pushes.find((p) => p.id === 11311);
    assert.ok(notice, "应推送 11311 奖励提示");
    assert.equal(notice.decoded.t2y3pe, 1);

    const beforeTen = bagCount(core(), KEY_ID);
    const ten = await call(12721, { t2i3mes: 10 });
    assert.equal(ten.decoded.code, 1);
    assert.equal(bagCount(core(), KEY_ID), beforeTen - 10);
    assert.ok(ten.decoded.reward.length >= 1);
    noErrors();
  });

  await t.test("12721 红色圣物保底 40/60/80/100：跨档重置并循环，奖励 50 个红色碎片", async () => {
    const tiers = [
      { tier: 0, threshold: 40, nextTier: 1, nextLimit: 60 },
      { tier: 1, threshold: 60, nextTier: 2, nextLimit: 80 },
      { tier: 2, threshold: 80, nextTier: 3, nextLimit: 100 },
      { tier: 3, threshold: 100, nextTier: 0, nextLimit: 40 },
    ];
    for (const step of tiers) {
      holy().tier = step.tier;
      holy().times = step.threshold - 1;
      holy().first_done = true;
      holy().first_used = 10;
      const before = bagCount(core(), KEY_ID);
      const r = await call(12721, { t2i3mes: 1 });
      assert.equal(r.decoded.code, 1, `tier ${step.tier} 单抽应成功`);
      assert.equal(r.decoded.color, 3, `tier ${step.tier} 保底应为红色`);
      assert.equal(r.decoded.times, 0);
      assert.equal(r.decoded.limit_times, step.nextLimit);
      assert.equal(holy().tier, step.nextTier);
      assert.equal(holy().times, 0);
      assert.equal(bagCount(core(), KEY_ID), before - 1);
      const red = r.decoded.reward.find((x) => redPoolSet.has(x.item_id));
      assert.ok(red, "保底奖励应来自红色圣物碎片池");
      assert.equal(red.item_num, 50, "红色圣物碎片应一次给 50 个");
      const notice = r.pushes.find((p) => p.id === 11311);
      assert.ok(notice);
      assert.ok(notice.decoded.l2i3st.some((x) => x.b2a3se_id === red.item_id));
    }
    noErrors();
  });

  await t.test("12721 前 10 抽至少出 1 个 color>=2（first_color_num={2,1}）", async () => {
    // 选一个首抽落在“紫色/洗练石”区间（color=1）的种子；第 10 抽必须被奖励保底纠偏。
    let seed = 1;
    while (lcgNext(seed) / 4294967296 < 0.6) seed += 1;
    holy().tier = 0;
    holy().times = 0;
    holy().first_used = 9;
    holy().first_got = 0;
    holy().first_done = false;
    holy().rng = seed;
    const r = await call(12721, { t2i3mes: 1 });
    assert.equal(r.decoded.code, 1);
    assert.ok(r.decoded.color >= 2, "第 10 抽应被强制为 color>=2");
    assert.ok(holy().first_got >= 1);
    assert.equal(holy().first_done, true);
    noErrors();
  });

  await t.test("12721 非法次数/圣物秘钥不足：失败且不扣费、不推进", async () => {
    const c = core();
    const beforeTimes = holy().times;
    const beforeTier = holy().tier;
    const beforeKeys = bagCount(c, KEY_ID);
    const bad = await call(12721, { t2i3mes: 2 });
    assert.equal(bad.decoded.code, 0);
    assert.equal(holy().times, beforeTimes);
    assert.equal(holy().tier, beforeTier);
    assert.equal(bagCount(c, KEY_ID), beforeKeys);

    const removed = removeBagByBase(c, KEY_ID, bagCount(c, KEY_ID));
    assert.equal(removed, true);
    const noMoney = await call(12721, { t2i3mes: 1 });
    assert.equal(noMoney.decoded.code, 0);
    assert.equal(holy().times, beforeTimes);
    assert.equal(holy().tier, beforeTier);
    assert.equal(bagCount(c, KEY_ID), 0);
    addBagItem(c, KEY_ID, 100, config, { allowOverflow: true });
    noErrors();
  });

  await t.test("12720/12721 每日礼包跨日清零，活动礼包保留（与 12723 共用 buyTimes）", async () => {
    // 之前测试中已选择过心愿圣物；跨日不应清掉它。
    const savedSelect = holy().select.slice();
    holy().day = "2000-01-01";
    holy().buyTimes["13001"] = 1; // r2e3set_type=1 每日
    holy().buyTimes["13003"] = 1; // r2e3set_type=2 活动
    const view = await call(12720);
    const byId = (id) => view.decoded.list.find((x) => x.gift_id === id);
    assert.equal(byId(13001).buy_times, 0, "每日礼包跨日重置");
    assert.equal(byId(13003).buy_times, 1, "活动礼包跨日保留");
    assert.deepEqual(holy().select, savedSelect, "心愿选择跨日保留");

    // 与 wish.js 既有 12723 联调：买一次后 12720 能看到 buy_times。
    const bought = await call(12723, { gift_id: 13001 });
    assert.equal(bought.decoded.code, 1);
    assert.equal(bought.decoded.buy_times, 1);
    const view2 = await call(12720);
    assert.equal(view2.decoded.list.find((x) => x.gift_id === 13001).buy_times, 1);
    const again = await call(12723, { gift_id: 13001 });
    assert.equal(again.decoded.code, 0, "每日礼包限购 1 次");
    noErrors();
  });

  await t.test("12710/12711 不属于圣物子页且不注册；12723 既有实现保持", async () => {
    assert.equal(dispatch.handlers.has(12710), false);
    assert.equal(dispatch.handlers.has(12711), false);
    assert.equal(dispatch.statusOf(12710), "stub");
    assert.equal(dispatch.statusOf(12711), "stub");
    for (const id of [12720, 12721, 12722, 12723]) {
      assert.equal(dispatch.statusOf(id), "implemented", `id ${id} 应为 implemented`);
    }
    noErrors();
  });

  noErrors();
});
