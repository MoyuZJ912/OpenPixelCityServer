// systems/core 真实测试：真实 codec + 真实 config + 临时 dataDir 的真实 store + createDispatcher + core.register
// 运行：cd private-server && node --test test/systems/core.test.mjs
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
import core, { CORE_HANDLERS } from "../../src/systems/core/index.js";
import { registerDailyResetJob } from "../../src/systems/core/task.js";
import { createScheduler } from "../../src/systems/scheduler.js";
import { createSessionHub } from "../../src/ws/hub.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../../..");
const gameRoot = path.resolve(process.env.XK_ROOT || path.resolve(projectRoot, ".."));

test("systems/core: 注册/读写一致/持久化/回包 schema", async (t) => {
  const protocol = loadProtocol(path.join(gameRoot, "_meta", "xkpro.decoded.json"));
  const config = await loadConfigs(gameRoot);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xkc-core-"));
  t.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  const logs = [];
  const store = createStore({ dataDir, log: (m) => logs.push(String(m)) });
  store.getOrCreateAccount("u-local", { channel: "local" });
  const player = store.createPlayer("u-local", { name: "核心测试", sex: 1 });
  const account = store.getAccount("u-local");
  const dispatch = createDispatcher({ protocol, store, config, log: (m) => logs.push(String(m)) });
  await core.register(dispatch, { store, config, protocol, log: (m) => logs.push(String(m)) });

  // 只验证 schema 的发送端：每条回包都用真实 codec 编码再解码，失败会让 dispatch 记日志
  async function invoke(dp, pl, id, data = {}) {
    const captured = [];
    const session = {
      uid: account.uid,
      account,
      player: pl,
      send(rid, obj) {
        const fields = protocol.s1toc2.get(rid);
        assert.ok(fields, `response id ${rid} has no s1toc2 schema`);
        const bytes = encodeFields(fields, obj);
        const decoded = decodeFields(fields, bytes);
        captured.push({ id: rid, obj, decoded, bytes });
      },
    };
    await dp.handle(session, id, data);
    const same = captured.filter((x) => x.id === id);
    return { captured, res: same.length ? same[same.length - 1].decoded : null, all: same };
  }
  const call = (id, data = {}, pl = player) => invoke(dispatch, pl, id, data);

  const state = () => player.state.core;
  const cur = () => state().currency;
  const bagItems = () => state().bag.items;
  const bagCount = (base) => bagItems().filter((it) => it.b2a3se_id === base).reduce((n, it) => n + it.n2u3m, 0);
  const findBag = (base) => bagItems().find((it) => it.b2a3se_id === base);
  const heroById = (id) => state().heroes.list.find((h) => h.i2d === id);
  const T = (name) => config.get(name);

  await t.test("注册的 70 个 handler 都来自 groups.core，且不含 ws-auth/10003/social 区间", () => {
    const assignment = JSON.parse(
      fs.readFileSync(path.join(projectRoot, "integration/protocol-usage/group-assignment.json"), "utf8"),
    );
    const coreIds = new Set(assignment.groups.core);
    const registered = [...dispatch.handlers.keys()].sort((a, b) => a - b);
    assert.equal(registered.length, CORE_HANDLERS.length);
    assert.equal(registered.length, 70, "core handler 数应为 70（主城建筑 core 段 + 13324/13325/13326 区域解锁）");
    for (const id of registered) {
      assert.ok(coreIds.has(id), `${id} 不在 groups.core`);
      assert.ok(protocol.s1toc2.has(id), `${id} 没有 s1toc2 schema`);
      assert.ok(dispatch.metas.get(id).status && dispatch.metas.get(id).path, `${id} 缺少 status/path 元数据`);
    }
    for (const id of [10000, 10001, 10002, 10003, 10004, 10005, 10006, 11716]) {
      assert.equal(dispatch.handlers.has(id), false, `不得注册 ws-auth/推送 id ${id}`);
    }
    for (const id of registered) {
      assert.equal(id >= 15000 && id <= 15015, false, `不得注册 social 区间 id ${id}`);
      assert.equal(id >= 15300 && id <= 15346, false, `不得注册 social 区间 id ${id}`);
    }
    // 同组 economy 负责的读协议不能被 core 抢注
    for (const id of [11703, 11707, 11709, 11711, 11714]) {
      assert.equal(dispatch.handlers.has(id), false, `${id} 属于 economy，core 不得注册`);
    }
    const statusCounts = {};
    for (const [, meta] of dispatch.metas) statusCounts[meta.status] = (statusCounts[meta.status] || 0) + 1;
    console.log(`[core] registered=${registered.length} statuses=${JSON.stringify(statusCounts)}`);
    console.log(`[core] ids=${registered.join(",")}`);
  });

  await t.test("读协议：11101/11112/11116/10101/11717/11705/11721/11701/11702/11301/11312/12000/12001/11401/16030/16100", async () => {
    const info = await call(11101);
    assert.ok(info.res, "11101 必须有回包");
    assert.equal(info.res.n2a3me, "核心测试");
    assert.equal(info.res.p2l3ayer_id, `0~${player.id}`);
    assert.equal(info.res.l2e3v, 1);
    assert.equal(info.res.c2o3in, "0~100000");
    assert.equal(info.res.g2o3ld, 1000);
    assert.equal(info.res.s2e3x, 1);

    const lv = await call(11112);
    assert.equal(lv.res.l2e3v, 1);
    assert.equal((await call(11116)).res.c2h3arge, 0);
    const world = await call(10101);
    assert.equal(world.res.w2o3rld_lev, 1);

    const setting = await call(11717);
    assert.equal(setting.res.s2e3tting, "{}");

    const figures = await call(11705);
    assert.equal(figures.res.f2i3gure_id, 1);
    assert.ok(figures.res.f2i3gures.some((f) => f.f2i3gure_id === 1));

    const shower = await call(11721);
    assert.deepEqual(shower.res.s2h3ow, []);

    const shows1 = await call(11701);
    const shows2 = await call(11702);
    assert.deepEqual(shows1.res.s2h3ows, []);
    assert.deepEqual(shows2.res.s2h3ows, []);

    // 背包：普通页签应为初始的 20110201(装备强化石) 与 20130100(委托刷新卷)
    const bagNormal = await call(11301, { t2y3pe: 2 });
    assert.equal(bagNormal.res.t2y3pe, 2);
    assert.equal(bagNormal.res.v2o3lume, 1000);
    const normalBases = bagNormal.res.l2i3st.map((it) => it.b2a3se_id).sort();
    assert.deepEqual(normalBases, [20110201, 20130100].sort((a, b) => a - b));

    const bagGift = await call(11301, { t2y3pe: 3 });
    const chest0 = bagGift.res.l2i3st.find((it) => it.b2a3se_id === 30110101);
    assert.ok(chest0, "初始背包应有蓝色一阶信念宝箱");
    assert.equal(chest0.n2u3m, 2);

    const count = await call(11312, { i2d: 33200101 });
    assert.equal(count.res.c2o3de, 1);
    assert.equal(count.res.i2d, 33200101);
    assert.equal(count.res.items.reduce((n, x) => n + x.v, 0), 1);

    const heroes = await call(12000);
    assert.equal(heroes.res.l2i3st.length, 2);
    assert.equal(heroes.res.g2i3rd_count, 300);
    assert.equal(heroes.res.a2d3d_count, 0);
    const hero = heroes.res.l2i3st.find((h) => h.b2a3se_id === 202020);
    const hero2 = heroes.res.l2i3st.find((h) => h.b2a3se_id === 102010);
    assert.ok(hero, "初始英雄应包含 202020(温德尔)");
    assert.ok(hero2, "初始英雄应包含 102010(咩咩)");
    assert.equal(hero.l2e3vel, 1);
    assert.equal(hero.s2t3ar, 4);
    assert.equal(hero2.l2e3vel, 1);
    assert.equal(hero2.s2t3ar, 4);
    const detail = await call(12001, { i2d: hero.i2d });
    assert.equal(detail.res.i2d, hero.i2d);
    assert.equal(detail.res.l2e3vel, 1);

    const mails = await call(11401);
    assert.equal(mails.res.m2a3ils.length, 2);
    assert.equal(mails.res.m2a3ils.find((m) => m.i2d === "m1").c2o3llect_status, 0);

    const guide = await call(16030);
    assert.equal(guide.res.task_list[0].id, 101);
    assert.equal(guide.res.task_list[0].status, 0);
    assert.equal(guide.res.task_list[0].target_value, 2);

    const activity = await call(16100);
    assert.equal(activity.res.d2a3ily_list.length, 16);
    const loginTask = activity.res.d2a3ily_list.find((x) => x.t2a3sk_id === 1);
    assert.equal(loginTask.n2u3m, 1);
    assert.equal(loginTask.i2s3_get, 0);
    assert.equal(activity.res.a2c3tive, 0);
  });

  await t.test("主线分支/成就初始读协议 16020/16200 回官服结构", async () => {
    const branch = await call(16020);
    assert.deepEqual(branch.res, { l2i3st: [] });
    const achievement = await call(16200);
    assert.equal(achievement.res.l2e3v, 0);
    assert.equal(achievement.res.e2x3p, 3);
    assert.deepEqual(achievement.res.t2a3sk_list, [
      { m2a3pping: 501, t2a3sk_val: 5 },
      { m2a3pping: 1501, t2a3sk_val: 19 },
      { m2a3pping: 4601, t2a3sk_val: 8085 },
      { m2a3pping: 1417, t2a3sk_val: 1 },
      { m2a3pping: 1201, t2a3sk_val: 2 },
    ]);
  });

  await t.test("资料写协议：改名/设置/形象/头像/头像框/称号/气泡/展示/自定义头像", async () => {
    const rename = await call(11713, { n2a3me: "改名后" });
    assert.equal(rename.res.c2o3de, 1);
    assert.equal(rename.res.n2a3me, "改名后");
    assert.equal((await call(11101)).res.n2a3me, "改名后");
    assert.equal(player.name, "改名后");
    assert.equal(state().renameCount, 1);

    const settingText = JSON.stringify({ music_volume: 1, effect_volume: 0 });
    const saved = await call(11718, { s2e3tting: settingText });
    assert.equal(saved.res.c2o3de, 0);
    assert.equal((await call(11717)).res.s2e3tting, settingText);

    assert.equal((await call(11706, { f2i3gure_id: 2 })).res.c2o3de, 1);
    const figures = await call(11705);
    assert.equal(figures.res.f2i3gure_id, 2);
    assert.ok(figures.res.f2i3gures.some((f) => f.f2i3gure_id === 2));

    assert.equal((await call(11708, { i2c3on_id: 9 })).res.i2c3on_id, "9");
    assert.equal(state().profile.iconId, "9");

    assert.equal((await call(11710, { f2r3ame_id: 3 })).res.c2o3de, 1);
    assert.equal(state().profile.frameId, 3);
    assert.equal((await call(11712, { t2i3tle_id: 4 })).res.c2o3de, 1);
    assert.equal(state().profile.titleId, 4);
    assert.equal((await call(11704, { b2u3bble_id: 5 })).res.c2o3de, 1);
    assert.equal(state().profile.bubbleId, 5);

    const setShow = await call(11722, { t2y3pe: 1, i2d: 7 });
    assert.equal(setShow.res.c2o3de, 1);
    const shows = await call(11721);
    const row = shows.res.s2h3ow.find((x) => x.t2y3pe === 1);
    assert.ok(row, "11721 应包含 type=1 的展示设置");
    assert.ok(row.l2i3st.some((x) => x.i2d === "7"));

    const avatar = await call(11723, { u2r3l: "local://avatar.png" });
    assert.equal(avatar.res.c2o3de, 1);
    assert.equal(state().profile.avatarUrl, "local://avatar.png");
  });

  await t.test("背包写协议：11305 使用宝箱→随机奖励进入背包，11312/11301 读回", async () => {
    const chest = findBag(30110101);
    assert.ok(chest, "需要初始宝箱");
    const beforeChest = bagCount(30110101);
    const giftRows = Object.values(T("g4i5ft_cfg")["g2i3ftInfo"]).filter((r) => r.i2n3dex === 30110101);
    const giftBases = new Set(giftRows.map((r) => r.b2a3se_id));
    const giftTotal = () => bagItems().filter((it) => giftBases.has(it.b2a3se_id)).reduce((n, it) => n + it.n2u3m, 0);
    const beforeGift = giftTotal();

    const used = await call(11305, { t2y3pe: 3, i2d: chest.i2d, n2u3m: 1, a2r3gs: [] });
    assert.equal(used.res.c2o3de, 1);
    assert.equal(bagCount(30110101), beforeChest - 1);
    assert.ok(giftTotal() >= beforeGift + 1, "宝箱应至少发放 1 个 g4i5ft_cfg 奖励");

    const count = await call(11312, { i2d: 30110101 });
    assert.equal(count.res.items.reduce((n, x) => n + x.v, 0), beforeChest - 1);

    const bagGift = await call(11301, { t2y3pe: 3 });
    const chest2 = bagGift.res.l2i3st.find((it) => it.b2a3se_id === 30110101);
    assert.equal(chest2.n2u3m, beforeChest - 1);
  });

  await t.test("英雄写协议：升级/升星/穿戴/装备升级/卸下/交换/批量穿戴", async () => {
    const h1 = heroById(1);
    assert.ok(h1);
    const beforeExp = cur().h2e3ro_exp;
    const beforeCoin = cur().c2o3in;
    const h3 = T("h4e5ro_cfg")["3"];
    const career = Number(h1.c2a3reer || 1);
    const parsePair = (str, id) => {
      const m = String(str || "").match(new RegExp(`\\{\\s*${id}\\s*,\\s*(\\d+)\\s*\\}`));
      return m ? Number(m[1]) : 0;
    };
    const exp1 = parsePair(h3[String(career * 10000 + 1)].l2o3ss, 3);
    const exp2 = parsePair(h3[String(career * 10000 + 2)].l2o3ss, 3);
    const coin1 = parsePair(h3[String(career * 10000 + 1)].l2o3ss, 2);
    const coin2 = parsePair(h3[String(career * 10000 + 2)].l2o3ss, 2);

    const up = await call(12003, { i2d: h1.i2d, c2o3unt: 2, force: 0 });
    assert.equal(up.res.c2o3de, 1);
    assert.equal(cur().h2e3ro_exp, beforeExp - exp1 - exp2);
    assert.equal(cur().c2o3in, beforeCoin - coin1 - coin2);
    const detailUp = await call(12001, { i2d: h1.i2d });
    assert.equal(detailUp.res.l2e3vel, 3);

    const star = await call(12012, { s2t3ar_list: [{ i2d: h1.i2d, u2p3_star: 1, c2o3st_ids: [] }] });
    assert.equal(star.res.c2o3de, 1);
    assert.equal((await call(12001, { i2d: h1.i2d })).res.s2t3ar, 5);
    const starAgain = await call(12012, { s2t3ar_list: [{ i2d: h1.i2d, u2p3_star: 1, c2o3st_ids: [] }] });
    assert.equal(starAgain.res.c2o3de, 0, "星级上限应拒绝");
    assert.equal(heroById(1).s2t3ar, 5);

    const equipUid = findBag(33200101).i2d;
    const equipped = await call(12032, { hero_id: h1.i2d, pos: 1, i2t3em_id: equipUid });
    assert.equal(equipped.res.r2e3s, 1);
    let detail = await call(12001, { i2d: h1.i2d });
    let eq = detail.res.e2q3uip_list.find((e) => e.p2o3s === 1);
    assert.ok(eq, "12001 应读回已穿戴装备");
    assert.equal(eq.b2a3se_id, 33200101);
    assert.equal(bagItems().some((it) => it.i2d === equipUid), false, "穿戴后装备应从背包移出");

    const coinBefore = cur().c2o3in;
    const matBefore = bagCount(20110201);
    const eqUp = await call(12031, { hero_id: h1.i2d, pos: 1, type: 0 });
    assert.equal(eqUp.res.r2e3s, 1);
    assert.equal(eqUp.res.l2e3vel, 2);
    assert.equal(cur().c2o3in, coinBefore - 1000);
    assert.equal(bagCount(20110201), matBefore - 2);
    detail = await call(12001, { i2d: h1.i2d });
    eq = detail.res.e2q3uip_list.find((e) => e.p2o3s === 1);
    assert.equal(eq.b2a3se_id, 33200101, "12001 仍应读回该装备");
    // 12001 的 e2q3uip_list 协议不含 p2o3s_level，等级通过 12031 响应与持久化状态验证
    assert.equal(heroById(h1.i2d).e2q3uip_list.find((e) => e.p2o3s === 1).p2o3s_level, 2);

    const off = await call(12033, { hero_id: h1.i2d, pos: 1 });
    assert.equal(off.res.r2e3s, 1);
    detail = await call(12001, { i2d: h1.i2d });
    assert.equal(detail.res.e2q3uip_list.length, 0);
    assert.equal(bagCount(33200101), 1, "卸下后装备应回到背包");

    // 准备第二个英雄和同部位(头盔,class33/sub1)另一件装备，测试交换与批量穿戴
    const goods = T("i4t5em_cfg")["g2o3odsData"];
    const sub1Bases = Object.values(goods)
      .filter((x) => String(x.c2l3ass) === "33" && String(x.s2u3bclass) === "1")
      .map((x) => Number(x.b2a3se_id));
    const baseB = sub1Bases.find((b) => b !== 33200101);
    const baseC = Object.values(goods)
      .find((x) => String(x.c2l3ass) === "33" && String(x.s2u3bclass) === "2").b2a3se_id;

    const h2 = JSON.parse(JSON.stringify(h1));
    h2.i2d = 99;
    h2.b2a3se_id = 101010;
    h2.l2e3vel = 1;
    h2.s2t3ar = 3;
    h2.e2q3uip_list = [];
    h2.f2i3eld_list = [];
    h2.a2t3tr_list = [];
    state().heroes.list.push(h2);
    state().heroes.nextId = Math.max(state().heroes.nextId, 100);

    const injectItem = (base) => {
      const it = { i2d: state().bag.nextUid++, b2a3se_id: base, b2i3nd: 1, p2o3s: 0, n2u3m: 1, e2x3attr: [] };
      bagItems().push(it);
      return it;
    };
    const itemB = injectItem(baseB);
    const itemC = injectItem(baseC);

    // 英雄1 重新穿回头盔，英雄2 穿另一件同部位装备
    const equip1Uid = findBag(33200101).i2d;
    assert.equal((await call(12032, { hero_id: h1.i2d, pos: 1, i2t3em_id: equip1Uid })).res.r2e3s, 1);
    assert.equal((await call(12032, { hero_id: h2.i2d, pos: 1, i2t3em_id: itemB.i2d })).res.r2e3s, 1);

    const swap = await call(12039, { w2e3ar_hero_id: h1.i2d, r2o3b_hero_id: h2.i2d, p2o3s: 1 });
    assert.equal(swap.res.r2e3s, 1);
    const h1Equip = (await call(12001, { i2d: h1.i2d })).res.e2q3uip_list.find((e) => e.p2o3s === 1);
    const h2Equip = (await call(12001, { i2d: h2.i2d })).res.e2q3uip_list.find((e) => e.p2o3s === 1);
    assert.equal(h1Equip.b2a3se_id, baseB, "交换后英雄1应拿到英雄2的装备");
    assert.equal(h2Equip.b2a3se_id, 33200101, "交换后英雄2应拿到英雄1的装备");

    const batch = await call(12040, { hero_id: h1.i2d, pos_list: [{ pos: 2, i2t3em_id: itemC.i2d }] });
    assert.equal(batch.res.r2e3s, 1);
    const h1Equips = (await call(12001, { i2d: h1.i2d })).res.e2q3uip_list;
    assert.ok(h1Equips.some((e) => e.p2o3s === 2 && e.b2a3se_id === baseC), "批量穿戴应写入 pos=2");
  });

  await t.test("任务写协议：16101 每日活跃领取 / 16031 主线领取，写后读一致", async () => {
    const goldBefore = cur().g2o3ld;
    const claim = await call(16101, { t2y3pe: 1, i2d3s: [{ t2a3sk_id: 1 }], o2n3e_key: 0 });
    assert.equal(claim.res.c2o3de, 1);
    assert.equal(claim.res.a2c3tive, 10);
    assert.ok(claim.res.i2d3s.some((x) => x.t2a3sk_id === 1));
    assert.equal(cur().g2o3ld, goldBefore + 20);

    const act = await call(16100);
    const t1 = act.res.d2a3ily_list.find((x) => x.t2a3sk_id === 1);
    assert.equal(t1.i2s3_get, 1);
    assert.equal(act.res.a2c3tive, 10);
    assert.equal((await call(16101, { t2y3pe: 1, i2d3s: [{ t2a3sk_id: 1 }], o2n3e_key: 0 })).res.c2o3de, 0);

    const guide = await call(16030);
    const g101 = guide.res.task_list.find((x) => x.id === 101);
    assert.equal(g101.status, 0);
    assert.equal((await call(16031, { id: 101 })).res.c2o3de, 0, "未完成不能领");

    const mainRow = T("main_task_cfg")["2"]["101"];
    const target = Number(mainRow.v2a3l);
    state().tasks.guide.progress["101"] = target;
    const coinBefore = cur().c2o3in;
    const woodBefore = cur().wood;
    const claimGuide = await call(16031, { id: 101 });
    assert.equal(claimGuide.res.c2o3de, 1);
    assert.equal(cur().c2o3in, coinBefore + 1000);
    assert.equal(cur().wood, woodBefore + 30);
    const guide2 = await call(16030);
    assert.equal(guide2.res.task_list[0].id, 102, "领取 101 后当前任务切到 102");
    assert.equal(guide2.res.task_list.find((x) => x.id === 101), undefined, "已领取任务不再下发");
    assert.equal((await call(16031, { id: 101 })).res.c2o3de, 0);
  });

  await t.test("邮件写协议：11402 已读 / 11404 领附件 / 11403 打开 / 11405 删除", async () => {
    const beforeGold = cur().g2o3ld;
    const beforeChest = bagCount(30110101);

    const read = await call(11402, { i2d3s: [{ i2d: "m1" }] });
    assert.ok(read.res.i2d3s.some((x) => x.i2d === "m1"));
    let mails = await call(11401);
    assert.equal(mails.res.m2a3ils.find((m) => m.i2d === "m1").s2t3atus, 1);

    const claim = await call(11404, { t2y3pe: 1, i2d3s: [{ i2d: "m1" }] });
    assert.ok(claim.res.i2d3s.some((x) => x.i2d === "m1"));
    assert.equal(cur().g2o3ld, beforeGold + 200);
    assert.equal(bagCount(30110101), beforeChest + 1);
    mails = await call(11401);
    assert.equal(mails.res.m2a3ils.find((m) => m.i2d === "m1").c2o3llect_status, 1);
    const claimAgain = await call(11404, { t2y3pe: 1, i2d3s: [{ i2d: "m1" }] });
    assert.equal(claimAgain.res.i2d3s.length, 0, "附件不可重复领取");

    const opened = await call(11403, { i2d: "m2" });
    assert.equal(opened.res.i2d, "m2");
    mails = await call(11401);
    assert.equal(mails.res.m2a3ils.find((m) => m.i2d === "m2").s2t3atus, 1);

    const del = await call(11405, { t2y3pe: 2 });
    assert.equal(del.res.c2o3de, 1);
    assert.ok(del.res.i2d3s.some((x) => x.i2d === "m2"));
    mails = await call(11401);
    assert.equal(mails.res.m2a3ils.some((m) => m.i2d === "m2"), false);
    assert.ok(mails.res.m2a3ils.some((m) => m.i2d === "m1"), "有附件的邮件已领取但仍在列表");
  });

  // 11804 八日签到由 economy 组实现并注册（避免与 core.sign.js 重复注册；见 verifier-2 报告）。

  await t.test("重启 store 后读取一致（新 store + 新 dispatcher）与关键状态持久化", async () => {
    const snapshot = {
      name: player.name,
      level: player.level,
      gold: cur().g2o3ld,
      coin: cur().c2o3in,
      wood: cur().wood,
      heroExp: cur().h2e3ro_exp,
      iconId: state().profile.iconId,
      frameId: state().profile.frameId,
      titleId: state().profile.titleId,
      bubbleId: state().profile.bubbleId,
      figureId: state().profile.figureId,
      settings: state().profile.settings,
      avatarUrl: state().profile.avatarUrl,
      active: state().tasks.activity.active,
      signDays: [...state().sign8.days],
      activityTask1: state().tasks.activity.claimed["1"],
      guideTask101: state().tasks.guide.claimed["101"],
      chestCount: bagCount(30110101),
    };
    const store2 = createStore({ dataDir, log: () => {} });
    const player2 = store2.getPlayer(player.id);
    assert.ok(player2, "重启后角色应存在");
    const dispatch2 = createDispatcher({ protocol, store: store2, config, log: (m) => logs.push(String(m)) });
    await core.register(dispatch2, { store: store2, config, protocol });
    const account2 = store2.getAccount("u-local");
    const session = {
      uid: account2.uid,
      account: account2,
      player: player2,
      send(rid, obj) {
        const fields = protocol.s1toc2.get(rid);
        assert.ok(fields, `response id ${rid} missing schema`);
        encodeFields(fields, obj);
      },
    };
    const call2 = async (id, data = {}) => {
      const captured = [];
      await dispatch2.handle({
        ...session,
        send(rid, obj) {
          const fields = protocol.s1toc2.get(rid);
          const decoded = decodeFields(fields, encodeFields(fields, obj));
          if (rid === id) captured.push(decoded);
        },
      }, id, data);
      return captured.length ? captured[captured.length - 1] : null;
    };

    assert.equal(player2.name, snapshot.name);
    assert.equal(player2.state.core.currency.g2o3ld, snapshot.gold);
    assert.equal(player2.state.core.currency.c2o3in, snapshot.coin);
    assert.equal(player2.state.core.currency.wood, snapshot.wood);
    assert.equal(player2.state.core.currency.h2e3ro_exp, snapshot.heroExp);
    assert.equal(player2.state.core.profile.iconId, snapshot.iconId);
    assert.equal(player2.state.core.profile.frameId, snapshot.frameId);
    assert.equal(player2.state.core.profile.titleId, snapshot.titleId);
    assert.equal(player2.state.core.profile.bubbleId, snapshot.bubbleId);
    assert.equal(player2.state.core.profile.figureId, snapshot.figureId);
    assert.equal(player2.state.core.profile.settings, snapshot.settings);
    assert.equal(player2.state.core.profile.avatarUrl, snapshot.avatarUrl);
    assert.equal(player2.state.core.tasks.activity.active, snapshot.active);
    assert.deepEqual(player2.state.core.sign8.days, snapshot.signDays);
    assert.equal(player2.state.core.tasks.activity.claimed["1"], 1);
    assert.equal(player2.state.core.tasks.guide.claimed["101"], 1);

    const info = await call2(11101);
    assert.equal(info.n2a3me, snapshot.name);
    assert.equal(info.c2o3in, `0~${snapshot.coin}`);
    assert.equal(info.wood, snapshot.wood);
    assert.equal(info.h2e3ro_exp, `0~${snapshot.heroExp}`);

    assert.equal((await call2(11717)).s2e3tting, snapshot.settings);
    assert.equal((await call2(11705)).f2i3gure_id, snapshot.figureId);

    const hero = await call2(12001, { i2d: 1 });
    assert.equal(hero.l2e3vel, 3);
    assert.equal(hero.s2t3ar, 5);
    assert.ok(hero.e2q3uip_list.some((e) => e.p2o3s === 1 && e.b2a3se_id !== 33200101));
    assert.ok(hero.e2q3uip_list.some((e) => e.p2o3s === 2));

    const act = await call2(16100);
    assert.equal(act.a2c3tive, snapshot.active);
    assert.equal(act.d2a3ily_list.find((x) => x.t2a3sk_id === 1).i2s3_get, 1);

    const guide = await call2(16030);
    assert.equal(guide.task_list[0].id, 102, "领取 101 后重启仍从 102 开始");
    assert.equal(guide.task_list[0].status, 0);

    const mails = await call2(11401);
    assert.equal(mails.m2a3ils.length, 1);
    assert.equal(mails.m2a3ils[0].i2d, "m1");
    assert.equal(mails.m2a3ils[0].c2o3llect_status, 1);

    assert.equal(store2.stats().players, 1);
  });

  await t.test("多人排行 11500/11502/11503、11305 新道具分类与 16100 每日重置推送", async () => {
    // 准备第二名角色与公会写入 __xk_social_system__.xkSocialDb（不改现有角色）
    store.getOrCreateAccount("u-rank-2", { channel: "local" });
    const p2 = store.createPlayer("u-rank-2", { name: "榜一大佬", sex: 1 });
    p2.level = 55;
    p2.state.core = JSON.parse(JSON.stringify(player.state.core));
    p2.state.core.f2c = 600000;
    p2.state.core.maxFc = 600000;
    p2.state.core.currency.prosperity = 888;
    p2.state.battle = { mainline: { guard: 102005 }, dungeon: { "101": { guard: 1010012 } } };
    store.savePlayer(p2);

    const sysAcc = store.getOrCreateAccount("__xk_social_system__", { channel: "system" });
    sysAcc.xkSocialDb = {
      players: {
        [String(player.id)]: { id: player.id, name: player.name, level: player.level, fc: 1000, updatedAt: 1000 },
        [String(p2.id)]: { id: p2.id, name: p2.name, level: p2.level, fc: 600000, updatedAt: 2000 },
      },
      guilds: {
        "1": { id: 1, name: "星辰军团", level: 3, exp: 500, donations: 900, fc: 600000, createdAt: 1000 },
        "2": { id: 2, name: "像素联盟", level: 2, exp: 200, donations: 300, fc: 200000, createdAt: 1001 },
      },
    };
    store.saveAccount(sysAcc);

    // 11500 战力榜（type=1）
    const rPower = await call(11500, { t2y3pe: 1, p2a3ge: 1, n2u3m: 10 });
    assert.equal(rPower.res.t2y3pe, 1);
    assert.equal(rPower.res.t2o3tal, 2);
    assert.equal(rPower.res.l2i3st[0].n2a3me, "榜一大佬");
    assert.equal(rPower.res.l2i3st[0].r2a3nk, 1);
    assert.equal(rPower.res.s2e3lf_rank, 2);

    // 11500 等级榜（type=2）& 试炼之塔（type=14）& 繁荣度榜（type=101）& 联盟战力（type=43）
    assert.equal((await call(11500, { t2y3pe: 2, p2a3ge: 1, n2u3m: 10 })).res.l2i3st[0].n2a3me, "榜一大佬");
    assert.equal((await call(11500, { t2y3pe: 14, p2a3ge: 1, n2u3m: 10 })).res.l2i3st[0].s2o3rt_val_1, "0~1010012");
    assert.equal((await call(11500, { t2y3pe: 101, p2a3ge: 1, n2u3m: 10 })).res.l2i3st[0].s2o3rt_val_1, "0~888");
    const rGuild = await call(11500, { t2y3pe: 43, p2a3ge: 1, n2u3m: 10 });
    assert.equal(rGuild.res.l2i3st.length, 2);
    assert.equal(rGuild.res.l2i3st[0].n2a3me, "星辰军团");

    // 11502 里程碑领奖（r4a5nk_cfg[3]["1001"] 战力 >= 500000 奖励 {1,50}）
    const goldBeforeRk = cur().g2o3ld;
    const rkClaim = await call(11502, { t2y3pe: 1, l2i3st: [{ a2w3ard_id: 1001 }] });
    assert.equal(rkClaim.res.c2o3de, 1);
    assert.equal(cur().g2o3ld, goldBeforeRk + 50);
    assert.equal((await call(11502, { t2y3pe: 1, l2i3st: [{ a2w3ard_id: 1001 }] })).res.c2o3de, 0);

    // 11503 点赞（type=1, award={2,12888}），去重校验，11500 回读点赞数
    const coinBeforeLike = cur().c2o3in;
    const like1 = await call(11503, { t2y3pe: 1, i2d: p2.id });
    assert.equal(like1.res.c2o3de, 1);
    assert.equal(cur().c2o3in, coinBeforeLike + 12888);
    assert.equal((await call(11503, { t2y3pe: 1, i2d: p2.id })).res.c2o3de, 0);
    const rPowerAfter = await call(11500, { t2y3pe: 1, p2a3ge: 1, n2u3m: 10 });
    assert.equal(rPowerAfter.res.l2i3st[0].l2i3ke_count, 1);
    assert.equal(rPowerAfter.res.l2i3ke_count, 1);

    // 11305: 夏日秘药(36000000) / 皮肤激活(61050201) / 气泡解锁(60001046) / 幸运福袋诚实拒绝(30220146)
    const addTmp = (base, num = 1) => {
      const it = { i2d: state().bag.nextUid++, b2a3se_id: base, b2i3nd: 1, p2o3s: 0, n2u3m: num, e2x3attr: [] };
      bagItems().push(it);
      return it;
    };
    const potion = addTmp(36000000, 2);
    const vigBefore = cur().v2i3gour;
    assert.equal((await call(11305, { t2y3pe: 2, i2d: potion.i2d, n2u3m: 2, a2r3gs: [] })).res.c2o3de, 1);
    assert.equal(cur().v2i3gour, vigBefore + 2);

    const skinIt = addTmp(61050201, 1);
    assert.equal((await call(11305, { t2y3pe: 2, i2d: skinIt.i2d, n2u3m: 1, a2r3gs: [] })).res.c2o3de, 1);
    assert.ok(player.state.heroExt?.fashions, "皮肤道具应写入 heroExt.fashions");
    assert.equal(bagCount(61050201), 0);

    const bubbleIt = addTmp(60001046, 1);
    assert.equal((await call(11305, { t2y3pe: 2, i2d: bubbleIt.i2d, n2u3m: 1, a2r3gs: [] })).res.c2o3de, 1);
    assert.ok(state().profile.ownedBubbles.some((b) => b.b2u3bble_id === 60001046));

    const luckyBag = addTmp(30220146, 1);
    assert.equal((await call(11305, { t2y3pe: 3, i2d: luckyBag.i2d, n2u3m: 1, a2r3gs: [] })).res.c2o3de, 0);
    assert.equal(bagCount(30220146), 1, "无配置表福袋不得扣除");

    // 每日重置调度推送 16100
    const hub = createSessionHub({ protocol, store, log: () => {} });
    const pushed = [];
    const onlineSession = { sid: "s1", player, send(id, obj) { pushed.push({ id, obj }); } };
    hub.attach(onlineSession);
    const scheduler = createScheduler({ tickMs: 60000, log: () => {}, ctx: { store, config, protocol, hub } });
    assert.equal(registerDailyResetJob(scheduler, { store, config, hub }), true);
    state().tasks.activity.dayKey = "2000-01-01";
    state().tasks.activity.active = 50;
    state().tasks.activity.claimed = { "1": 1 };
    await scheduler.runTick(Date.now() + 2 * 86400 * 1000);
    assert.ok(pushed.some((m) => m.id === 16100), "跨天应通过 hub 推送 16100");
    assert.equal(state().tasks.activity.active, 0);
  });

  await t.test("全程没有 dispatch handler error / encode error 日志", () => {
    const errors = logs.filter((l) => /error|failed|Exception/i.test(l));
    assert.deepEqual(errors, []);
  });
});
