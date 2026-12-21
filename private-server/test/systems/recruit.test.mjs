// 主招募（12700/12701）：真实协议/config、临时 dataDir、真实 dispatcher。
//
// 覆盖：类型列表、每日免费、付费扣费、5 星保底、写 core.heroes、每日重置、
// 免费次数/累计次数持久化。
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
import { ensureCore, bagCount } from "../../src/systems/core/state.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(__dirname, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");

test("systems/recruit: 主招募 12700/12701", async (t) => {
  const protocol = loadProtocol(PROTO_PATH);
  const config = await loadConfigs(PROJECT_ROOT);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-recruit-test-"));
  t.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });
  const logs = [];
  const log = (message) => logs.push(String(message));
  const store = createStore({ dataDir, log });
  const dispatch = createDispatcher({ protocol, store, config, log });
  await economy.register(dispatch, { protocol, store, config, log });
  store.getOrCreateAccount("recruit-uid", { channel: "local" });
  const player = store.createPlayer("recruit-uid", { name: "招募测试", sex: 1 });
  const account = store.getAccount("recruit-uid");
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
  function heroCount() {
    return ensureCore(player, config).core.heroes.list.length;
  }
  function currency(name) {
    return Number(ensureCore(player, config).core.currency[name] || 0);
  }
  function recruitScrolls() {
    return bagCount(ensureCore(player, config).core, 20210100);
  }

  await t.test("12700 初始列表：7 种招募，type1 免费/保底字段", async () => {
    const r = await call(12700);
    assert.equal(r.decoded.p2u3b_list.length, 7);
    assert.deepEqual(r.decoded.p2u3b_list.map((x) => x.t2y3pe), [7, 6, 5, 4, 3, 2, 1]);
    const type1 = r.decoded.p2u3b_list.find((x) => x.t2y3pe === 1);
    assert.equal(type1.d2a3ily_count, 0);
    assert.equal(type1.s2u3m_count, 0);
    assert.equal(type1.t2e3n_ensure, 10);
    for (const row of r.decoded.p2u3b_list.filter((x) => x.t2y3pe !== 1)) {
      assert.equal(row.t2e3n_ensure, 0);
    }
  });

  await t.test("12701 首抽必出203010(雪伊5星)并推12000 → 付费单抽 → 9次未出5星保底", async () => {
    const beforeHeroes = heroCount();
    const beforeDiamonds = currency("g2o3ld");
    const beforeScrolls = recruitScrolls();
    const beforeScore = currency("p2u3b_score");
    const free = await call(12701, { t2y3pe: 1, c2o3unt: 1 });
    assert.equal(free.decoded.c2o3de, 1);
    assert.equal(free.decoded.h2e3ro_list.length, 1);
    assert.equal(free.decoded.h2e3ro_list[0].b2a3se_id, 203010, "首抽必出池101的203010(雪伊)");
    assert.equal(free.decoded.h2e3ro_list[0].s2t3ar, 5, "首抽雪伊应为5星");
    assert.equal(free.decoded.h2e3ro_list[0].i2s3_show_new, 1, "首抽雪伊应标记为新英雄");
    assert.equal(player.state.economy.recruit.types["1"].pity, 0, "出5星后保底计数归零");
    assert.equal(free.decoded.d2a3ily_count, 1);
    assert.equal(heroCount(), beforeHeroes + 1);
    assert.ok(ensureCore(player, config).core.heroes.list.some((h) => h.b2a3se_id === 203010 && h.s2t3ar === 5));
    const heroSync = free.pushes.find((p) => p.id === 12000);
    assert.ok(heroSync, "12701 应推送 12000 同步英雄列表");
    assert.ok(heroSync.decoded.l2i3st.some((h) => h.b2a3se_id === 203010 && h.s2t3ar === 5));
    assert.equal(currency("g2o3ld"), beforeDiamonds, "免费抽不应扣星钻");
    assert.equal(recruitScrolls(), beforeScrolls, "免费抽不应扣招募卷");
    assert.equal(currency("p2u3b_score"), beforeScore + 10, "type1 每次送 10 积分");

    const beforePaidScrolls = recruitScrolls();
    const paid = await call(12701, { t2y3pe: 1, c2o3unt: 1 });
    assert.equal(paid.decoded.c2o3de, 1);
    assert.equal(paid.decoded.h2e3ro_list.length, 1);
    assert.equal(paid.decoded.d2a3ily_count, 1, "付费单抽不消耗每日免费次数");
    assert.equal(recruitScrolls(), beforePaidScrolls - 1, "优先扣 1 张招募卷");
    assert.ok(paid.pushes.some((p) => p.id === 11303 || p.id === 11304), "消耗招募卷应推送背包变化");
    assert.equal(currency("g2o3ld"), beforeDiamonds, "有招募卷时不扣星钻");
    assert.equal(currency("p2u3b_score"), beforeScore + 20);

    const beforePityScrolls = recruitScrolls();
    player.state.economy.recruit.types["1"].pity = 9;
    const pity = await call(12701, { t2y3pe: 1, c2o3unt: 1 });
    assert.equal(pity.decoded.c2o3de, 1);
    assert.equal(pity.decoded.h2e3ro_list.length, 1);
    assert.ok(pity.decoded.h2e3ro_list[0].s2t3ar >= 5, "第10抽保底应为5星");
    assert.equal(player.state.economy.recruit.types["1"].pity, 0);
    assert.equal(recruitScrolls(), beforePityScrolls - 1);
    assert.equal(currency("g2o3ld"), beforeDiamonds);
    noErrors();
  });

  await t.test("type7 积分招募必出5星并扣积分；type1 十连按多抽价格扣费", async () => {
    ensureCore(player, config).core.currency.p2u3b_score = 5000;
    const before7 = currency("p2u3b_score");
    const r7 = await call(12701, { t2y3pe: 7, c2o3unt: 1 });
    assert.equal(r7.decoded.c2o3de, 1);
    assert.equal(r7.decoded.h2e3ro_list.length, 1);
    assert.ok(r7.decoded.h2e3ro_list[0].s2t3ar >= 5);
    assert.equal(currency("p2u3b_score"), before7 - 1000);
    assert.equal(r7.decoded.d2a3ily_count, 0);

    ensureCore(player, config).core.currency.g2o3ld = 10000;
    const beforeTenScrolls = recruitScrolls();
    const beforeHeroes = heroCount();
    const ten = await call(12701, { t2y3pe: 1, c2o3unt: 10 });
    assert.equal(ten.decoded.c2o3de, 1);
    assert.equal(ten.decoded.h2e3ro_list.length, 10);
    assert.equal(ten.decoded.h2e3ro_list[0].b2a3se_id, 204030, "首次十连必出池104的204030(伊米尔)");
    assert.equal(ten.decoded.h2e3ro_list[0].s2t3ar, 5, "首次十连伊米尔应为5星");
    assert.equal(player.state.economy.recruit.types["1"].first_ten_done, true);
    assert.ok(ten.pushes.some((p) => p.id === 12000), "十连也应推送 12000");
    assert.equal(heroCount(), beforeHeroes + 10);
    assert.equal(recruitScrolls(), beforeTenScrolls - 10, "十连优先扣 10 张招募卷");
    assert.equal(currency("g2o3ld"), 10000, "有招募卷时不扣星钻");

    const view = await call(12700);
    const type1 = view.decoded.p2u3b_list.find((x) => x.t2y3pe === 1);
    assert.equal(type1.s2u3m_count, 13);
    assert.equal(type1.d2a3ily_count, 1);
    noErrors();
  });

  await t.test("非法参数/货币不足不扣费、不发英雄", async () => {
    const beforeHeroes = heroCount();
    const badType = await call(12701, { t2y3pe: 99, c2o3unt: 1 });
    assert.equal(badType.decoded.c2o3de, 0);
    const badCount = await call(12701, { t2y3pe: 1, c2o3unt: 11 });
    assert.equal(badCount.decoded.c2o3de, 0);
    assert.equal(heroCount(), beforeHeroes);

    // 清空招募卷，验证回退到星钻；再清空星钻，验证货币不足。
    const core = ensureCore(player, config).core;
    core.bag.items = core.bag.items.filter((it) => Number(it.b2a3se_id) !== 20210100);
    core.currency.g2o3ld = 500;
    player.state.economy.recruit.types["1"].daily_count = 1;
    const diamondFallback = await call(12701, { t2y3pe: 1, c2o3unt: 1 });
    assert.equal(diamondFallback.decoded.c2o3de, 1);
    assert.equal(currency("g2o3ld"), 250, "无招募卷时单抽扣 250 星钻");
    assert.equal(heroCount(), beforeHeroes + 1);

    core.currency.g2o3ld = 0;
    const noMoney = await call(12701, { t2y3pe: 1, c2o3unt: 1 });
    assert.equal(noMoney.decoded.c2o3de, 0);
    assert.equal(heroCount(), beforeHeroes + 1);
    noErrors();
  });

  await t.test("阵营招募 type3：组合 hero id 兼容映射后可抽", async () => {
    const beforeHeroes = heroCount();
    const beforeFactionScrolls = bagCount(ensureCore(player, config).core, 20210200);
    const r = await call(12701, { t2y3pe: 3, c2o3unt: 1 });
    assert.equal(r.decoded.c2o3de, 1);
    assert.equal(r.decoded.h2e3ro_list.length, 1);
    assert.ok(r.decoded.h2e3ro_list[0].b2a3se_id > 0);
    assert.ok(r.decoded.h2e3ro_list[0].s2t3ar >= 4);
    assert.equal(heroCount(), beforeHeroes + 1);
    assert.equal(bagCount(ensureCore(player, config).core, 20210200), beforeFactionScrolls - 1);
    noErrors();
  });

  await t.test("跨天只清每日免费，保留累计次数/保底；重启后持久化", async () => {
    player.state.economy.recruit.types["1"].pity = 3;
    player.state.economy.day = "2000-01-01";
    const view = await call(12700);
    const type1 = view.decoded.p2u3b_list.find((x) => x.t2y3pe === 1);
    assert.equal(type1.d2a3ily_count, 0);
    assert.equal(type1.s2u3m_count, 14);
    assert.equal(player.state.economy.recruit.types["1"].pity, 3);
    assert.equal(heroCount(), 18);

    const store2 = createStore({ dataDir, log: () => {} });
    const p2 = store2.getPlayer(player.id);
    assert.ok(p2);
    assert.equal(p2.state.economy.recruit.types["1"].sum_count, 14);
    assert.equal(p2.state.economy.recruit.types["1"].pity, 3);
    assert.equal(p2.state.economy.recruit.types["1"].first_ten_done, true);
    assert.equal(p2.state.core.heroes.list.length, 18);
    noErrors();
  });

  await t.test("全新账号首次直接十连：第1位203010(雪伊)、第2位204030(伊米尔)", async () => {
    store.getOrCreateAccount("recruit-ten-first-uid", { channel: "local" });
    const pTen = store.createPlayer("recruit-ten-first-uid", { name: "首十连测试", sex: 1 });
    const aTen = store.getAccount("recruit-ten-first-uid");
    const sentTen = [];
    const sTen = {
      uid: String(pTen.uid),
      account: aTen,
      player: pTen,
      send(id, obj) {
        const fields = protocol.s1toc2.get(id);
        assert.ok(fields, `s1toc2 missing fields for id ${id}`);
        sentTen.push({ id, decoded: decodeFields(fields, encodeFields(fields, obj)) });
      },
    };
    await dispatch.handle(sTen, 12701, { t2y3pe: 1, c2o3unt: 10 });
    const resp = sentTen.find((m) => m.id === 12701);
    assert.ok(resp);
    assert.equal(resp.decoded.c2o3de, 1);
    assert.equal(resp.decoded.h2e3ro_list.length, 10);
    assert.equal(resp.decoded.h2e3ro_list[0].b2a3se_id, 203010);
    assert.equal(resp.decoded.h2e3ro_list[0].s2t3ar, 5);
    assert.equal(resp.decoded.h2e3ro_list[0].i2s3_show_new, 1);
    assert.equal(resp.decoded.h2e3ro_list[1].b2a3se_id, 204030);
    assert.equal(resp.decoded.h2e3ro_list[1].s2t3ar, 5);
    assert.equal(resp.decoded.h2e3ro_list[1].i2s3_show_new, 1);
    assert.equal(pTen.state.economy.recruit.types["1"].first_ten_done, true);
    assert.equal(pTen.state.economy.recruit.types["1"].sum_count, 10);
    const heroSync = sentTen.find((m) => m.id === 12000);
    assert.ok(heroSync);
    assert.ok(heroSync.decoded.l2i3st.some((h) => h.b2a3se_id === 203010 && h.s2t3ar === 5));
    assert.ok(heroSync.decoded.l2i3st.some((h) => h.b2a3se_id === 204030 && h.s2t3ar === 5));

    // 第二次十连不再强插新手池（除非随机命中）
    sentTen.length = 0;
    await dispatch.handle(sTen, 12701, { t2y3pe: 1, c2o3unt: 10 });
    const resp2 = sentTen.find((m) => m.id === 12701);
    assert.equal(resp2.decoded.c2o3de, 1);
    assert.notEqual(resp2.decoded.h2e3ro_list[0].b2a3se_id, 203010);
    assert.notEqual(resp2.decoded.h2e3ro_list[0].b2a3se_id, 204030);
    noErrors();
  });
});
