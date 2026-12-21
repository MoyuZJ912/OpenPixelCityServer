// Player/City/Misc Ext 完整集成测试：
// 真实 codec + 真实 config + 临时 dataDir/store + 现有 core/battle/social/economy + misc-ext + 真实 dispatcher。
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
import battle from "../../src/systems/battle/index.js";
import social from "../../src/systems/social/index.js";
import economy from "../../src/systems/economy/index.js";
import miscExt, { MISC_EXT_HANDLERS, SKIPPED_PUSH_IDS } from "../../src/systems/core-ext/misc-ext.js";
import { ensureCore, addBagItem, bagCount, addCurrency, getCurrency, fromInt64 } from "../../src/systems/core/state.js";
import { ensureCityState, ARCH_STATE } from "../../src/systems/core/city-logic.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../../..");
const gameRoot = path.resolve(process.env.XK_ROOT || path.resolve(projectRoot, ".."));

const ALL_ASSIGNED_IDS = [
  10201, 10202, 11102, 11103, 11104, 11106, 11108, 11109, 11110, 11111,
  11113, 11115, 11118, 11119, 11120, 11121, 11125, 11126, 11307, 11308,
  11310, 11703, 11707, 11709, 11711, 11714, 11715, 11719, 11720, 11724,
  13317, 13318, 13322, 13327, 13328, 13331, 13402, 13403, 13410, 13424,
  13426, 13427, 13428, 13432, 13433, 13434, 13436, 13437, 13438, 17101,
  17103, 17104, 17199, 18123, 18130, 18133, 21102, 21103, 21106, 21107,
  21112, 21139, 21206, 22202, 22203, 22208, 22235, 22236, 23126, 23127,
  23128, 23129, 23130, 23136, 23141, 23142, 23143, 23144, 23145, 23146,
  23147, 23151, 27501, 27502, 27503, 27504, 30003, 30004, 30005, 30006,
  30008, 30009, 30010, 30011, 30012, 30013, 30020, 30021, 30031, 30040,
];

const NO_S2C_IDS = new Set([17104, 21206, 22208, 23136, 30010]);
const FORBIDDEN_PUSH_IDS = [13302, 13311, 13329];

function makeSession(protocol, account, player) {
  const session = {
    uid: account.uid,
    account,
    player,
    sent: [],
    send(rid, obj) {
      const fields = protocol.s1toc2.get(rid);
      assert.ok(fields, `response id ${rid} has no s1toc2 schema`);
      const encoded = encodeFields(fields, obj);
      const decoded = decodeFields(fields, encoded);
      session.sent.push({ id: rid, decoded });
    },
  };
  return session;
}

test("systems/misc-ext: 全量82个handler往返、零冲突、核心业务流与重启持久化", async (t) => {
  const protocol = loadProtocol(path.join(gameRoot, "_meta", "xkpro.decoded.json"));
  const config = await loadConfigs(gameRoot);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xkc-misc-ext-"));
  t.after(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ } });

  const errors = [];
  const log = (m) => {
    const s = String(m);
    if (s.includes("handler error") || s.includes("encode failed")) errors.push(s);
  };

  const store = createStore({ dataDir, log });
  const acc1 = store.getOrCreateAccount("u-misc-1", { channel: "local" });
  const p1 = store.createPlayer("u-misc-1", { name: "测试城主", sex: 1 });
  const acc2 = store.getOrCreateAccount("u-misc-2", { channel: "local" });
  const p2 = store.createPlayer("u-misc-2", { name: "切磋对手", sex: 2 });
  ensureCore(p1, config);
  ensureCore(p2, config);
  p2.state.core.heroes.list[0].f2c = 1;
  p2.state.core.f2c = 1;
  store.savePlayer(p1);
  store.savePlayer(p2);

  const dispatch = createDispatcher({ protocol, store, config, log });
  for (const g of [core, battle, social, economy]) {
    await g.register(dispatch, { store, config, protocol, log });
  }
  const beforeCount = dispatch.handlers.size;
  const registeredByMisc = await miscExt.register(dispatch, { store, config, protocol, log });

  const session = makeSession(protocol, acc1, p1);
  async function call(id, data = {}) {
    session.sent.length = 0;
    const reqFields = protocol.c1tos2.get(id);
    assert.ok(reqFields, `request id ${id} missing c1tos2 schema`);
    const roundTrippedReq = decodeFields(reqFields, encodeFields(reqFields, data || {}));
    await dispatch.handle(session, id, roundTrippedReq);
    const same = session.sent.filter((x) => x.id === id);
    return { res: same.length ? same[same.length - 1].decoded : null, all: session.sent.slice() };
  }

  await t.test("注册覆盖与边界：82个handler零冲突、18个纯推送跳过、不碰13302/13311/13329", async () => {
    const regIds = new Set(MISC_EXT_HANDLERS.map((h) => h.id));
    assert.equal(MISC_EXT_HANDLERS.length, 82);
    assert.equal(regIds.size, 82);
    assert.equal(SKIPPED_PUSH_IDS.length, 18);
    assert.equal(registeredByMisc, 82);
    assert.equal(dispatch.handlers.size, beforeCount + 82);

    const union = new Set([...regIds, ...SKIPPED_PUSH_IDS]);
    assert.equal(union.size, 100);
    for (const id of ALL_ASSIGNED_IDS) assert.ok(union.has(id), `missing assigned id ${id}`);
    for (const id of SKIPPED_PUSH_IDS) {
      assert.equal(dispatch.handlers.has(id), false, `push id ${id} must not be registered`);
    }
    for (const id of FORBIDDEN_PUSH_IDS) {
      assert.equal(dispatch.handlers.has(id), false, `forbidden push id ${id} must not be registered`);
    }
  });

  await t.test("主城进入协议：10201 / 13327 / 13424 / 13426 / 22202", async () => {
    const r10201 = await call(10201);
    assert.ok(Array.isArray(r10201.res.list));

    const { city } = ensureCityState(p1);
    // 放置一个可用产出建筑与一个生活建筑（如 4001 稻田）
    const prodBuilding = city.buildings.find((b) => toIntSafe(b.id) === 1002 || toIntSafe(b.id) === 1003) || city.buildings[0];
    prodBuilding.state = ARCH_STATE.USE;
    prodBuilding.level = Math.max(1, prodBuilding.level || 1);
    prodBuilding.prosperity = 150;
    const heroBase = p1.state.core.heroes.list[0].b2a3se_id;
    prodBuilding.heroes = [{ pos: 1, hero_id: heroBase, star: p1.state.core.heroes.list[0].s2t3ar, skin_id: 0 }];
    const lifeUid = 9901;
    city.buildings.push({
      uid: lifeUid,
      id: 4001,
      level: 1,
      state: ARCH_STATE.USE,
      direction: 1,
      pos_x: 10,
      pos_y: 10,
      total_sec: 0,
      finish_tick: 0,
      build_tick: 0,
      prosperity: 200,
      output_tick: Math.floor(Date.now() / 1000),
      output_stop_tick: 0,
      is_free: 1,
      heroes: [{ pos: 1, hero_id: heroBase, star: 5, skin_id: 0 }],
    });
    store.savePlayer(p1);

    const r13327 = await call(13327);
    assert.ok(r13327.res.hero_archs.length >= 1);
    assert.equal(r13327.res.hero_archs[0].base_id, heroBase);

    const r13424Miss = await call(13424, { uid: 999999 });
    assert.equal(r13424Miss.res.c2o3de, 0);
    const r13424 = await call(13424, { uid: lifeUid });
    assert.equal(r13424.res.c2o3de, 1);
    assert.equal(r13424.res.uid, lifeUid);
    assert.equal(r13424.res.prosperity, 200);
    assert.equal(r13424.res.hero_ids.length, 1);
    assert.equal(r13424.res.hero_ids[0].hero_id, heroBase);
    assert.ok(r13424.res.skill_lv >= 5);

    const r13426 = await call(13426, { list: [{ id: 1 }, { id: 2 }] });
    assert.equal(r13426.res.road_list.length, 2);

    const r22202 = await call(22202);
    assert.ok(r22202.res.t2i3me > 0);
    assert.equal(r22202.res.r2e3ward.length, 3);
  });

  await t.test("繁荣度 13318/13317/13322、快速产出 13402/13403/13410、区域 13331", async () => {
    const r13318 = await call(13318);
    assert.equal(r13318.res.prosperity_lv, 0);

    // 设置繁荣度不足时应失败（先置零建筑繁荣度测试）
    const { city } = ensureCityState(p1);
    const origProsp = city.buildings.map((b) => b.prosperity);
    city.buildings.forEach((b) => { b.prosperity = 0; });
    p1.state.core.currency.prosperity = 0;
    const failUp = await call(13317);
    assert.equal(failUp.res.c2o3de, 0);

    city.buildings.forEach((b, i) => { b.prosperity = origProsp[i]; });
    addCurrency(p1.state.core, "prosperity", 500);
    const goldBefore = getCurrency(p1.state.core, "g2o3ld");
    const okUp = await call(13317);
    assert.equal(okUp.res.c2o3de, 1);
    assert.equal(okUp.res.prosperity_lv, 1);
    assert.ok(getCurrency(p1.state.core, "g2o3ld") > goldBefore);

    const r13322 = await call(13322);
    assert.ok(Array.isArray(r13322.res.add_rates));

    const r13331 = await call(13331, { area_id: 2 });
    assert.deepEqual(r13331.res, {});
    assert.equal(p1.state.miscExt.city.lastViewedAreaId, 2);

    const lifeUid = 9901;
    const q1 = await call(13402, { uid: lifeUid });
    const q2 = await call(13403, { uid: lifeUid });
    assert.equal(q1.res.remainfree, 1);
    assert.equal(q2.res.paymax, 8);

    const fpFree = await call(13410, { uid: lifeUid, id: 0, times: 1 });
    assert.equal(fpFree.res.c2o3de, 1);
    assert.equal(fpFree.res.free_fast_left_times, 0);
    assert.equal(fpFree.res.pay_fast_use_times, 0);

    const goldBeforePay = getCurrency(p1.state.core, "g2o3ld");
    const fpPay = await call(13410, { uid: lifeUid, id: 0, times: 1 });
    assert.equal(fpPay.res.c2o3de, 1);
    assert.equal(fpPay.res.pay_fast_use_times, 1);
    assert.equal(getCurrency(p1.state.core, "g2o3ld"), goldBeforePay - 50);

    const fpTooMany = await call(13410, { uid: lifeUid, id: 0, times: 20 });
    assert.equal(fpTooMany.res.c2o3de, 0);
  });

  await t.test("道路 13427/13426/13428 与 主城行商 13432/13433/13434/13436/13437", async () => {
    const seg = { start_x: 1, start_y: 2, end_x: 3, end_y: 2 };
    const b1 = await call(13427, { type: 2, roads: [seg, seg] });
    assert.equal(b1.res.c2o3de, 1);
    const rd = await call(13426, { list: [{ id: 2 }] });
    assert.equal(rd.res.road_list[0].roads.length, 1);
    const rm = await call(13428, { roads: [seg] });
    assert.equal(rm.res.c2o3de, 1);
    const rdAfter = await call(13426, { list: [{ id: 2 }] });
    assert.equal(rdAfter.res.road_list[0].roads.length, 0);
    // 重新铺一条供持久化验证
    await call(13427, { type: 2, roads: [{ start_x: 5, start_y: 5, end_x: 6, end_y: 5 }] });

    const sp = await call(13432);
    assert.ok(sp.res.mid > 0);
    const info1 = await call(13433);
    assert.equal(info1.res.stage, 1);
    assert.equal(info1.res.hp_per, 10000);
    const ch = await call(13434);
    assert.equal(ch.res.code, 1);
    const info2 = await call(13433);
    assert.ok(info2.res.hp_per < 10000);
    assert.ok(fromInt64(info2.res.hit_hp) > 0);

    const st = await call(13436, { status: 1 });
    assert.equal(st.res.code, 1);
    assert.equal(st.res.status, 1);

    const g1 = await call(13437, { gift_id: 10101, stage: 1 });
    assert.equal(g1.res.code, 1);
    const gDup = await call(13437, { gift_id: 10101, stage: 1 });
    assert.equal(gDup.res.code, 0);
    const gBad = await call(13437, { gift_id: 99999, stage: 1 });
    assert.equal(gBad.res.code, 0);
  });

  await t.test("玩家/资料/装扮/红点/CDK/推送开关/背包合成与出售", async () => {
    assert.ok((await call(11703)).res.b2u3bbles.length >= 1);
    assert.ok((await call(11707)).res.i2c3ons.length >= 1);
    assert.ok((await call(11709)).res.f2r3ame.length >= 1);
    assert.ok((await call(11711)).res.t2i3tle.length >= 1);
    assert.equal((await call(11714)).res.l2e3v, p1.level);

    assert.equal((await call(11119, { v2a3l: 7 })).res.c2o3de, 1);
    const reds = await call(11118);
    assert.ok(reds.res.l2i3st.some((r) => r.v2a3l === 7));

    const viewSelf = await call(11106, { p2l3ayer_id: p1.id, t2y3pe: 1 });
    assert.equal(viewSelf.res.n2a3me, p1.name);
    const viewOther = await call(11106, { p2l3ayer_id: p2.id, t2y3pe: 2 });
    assert.equal(viewOther.res.n2a3me, p2.name);

    p1.state.heroExt = {
      lordEquips: { slots: { "1": { p2o3s: 1, i2d: 10, b2a3se_id: 33200101, e2x3attr: [], p2o3s_level: 5, f2i3re_big_level: 1, f2i3re_small_level: 2 } }, locked: {} },
      equipComb: { lev: 3, starValue: 5, locked: {} },
      jx: { step: 1, lev: 2, runes: { "1": { i2d: 1, s2t3ar: 2 } }, colors: { "1": 3 } },
      starMap: { maps: { "1": { "101": 1, "111": 1 } } },
      codex: { "202020": { b2a3se_id: 202020, i2s3_award: 4, m2a3x_star: 4 } },
      fashions: { "105010": { "10501011": 1 } },
      henshin: { trammels: { "1": 2 }, julingLvl: 3, julingExp: 0, julingAccExp: 50, acts: [101], henshinLvl: 2 },
    };
    p1.state.growthExt = {
      beast: { beasts: { "4001": { b2e3ast_id: 4001, p2o3s: 1, s2t3ar: 2, l2e3v: 3, s2t3ar_stage: 1, a2w3ake: 0, seal_list: [] } }, related: { "1": 1 } },
      gear: { gears: { "401": { i2d: 401, s2t3ar: 1, l2e3v: 2, e2q3m_list: [], h2e3ro_list: [], stone_list: [] } }, activeTj: { "1": 1 } },
      girl: { girls: { "603010": { i2d: 603010, s2t3ar: 1, l2e3v: 2, p2o3s: 1 } }, tujian: [1] },
      collection: { items: { "400101": { i2d: 400101, s2t3ar: 1 } }, trammels: { "4001": { i2d: 4001, s2t3ar: 1 } } },
      dragonSoul: { is_wake: 1, wake_level: 2, master_stage: 1, master_level: 10, bless_stage: 1, bless_level: 5 },
    };
    const pwr = await call(11120, { p2l3ayer_id: p1.id });
    assert.equal(pwr.res.l2i3st.length, 1);
    const pb = pwr.res.l2i3st[0];
    assert.ok(pb.h2e3ro_list.length >= 1);
    assert.ok(fromInt64(pb.e2q3uip_fc) > 0, "equip fc should be aggregated");
    assert.ok(fromInt64(pb.j2x3_fc) > 0, "jx fc should be aggregated");
    assert.ok(fromInt64(pb.b2e3ast_fc) > 0, "beast fc should be aggregated");
    assert.ok(fromInt64(pb.s2t3ar_fc) > 0, "starMap fc should be aggregated");
    assert.ok(fromInt64(pb.e2m3aki_fc) > 0, "emaki fc should be aggregated");
    assert.ok(fromInt64(pb.m2a3trix_fc) > 0, "collection matrix fc should be aggregated");
    assert.ok(fromInt64(pb.g2e3ar_fc) > 0, "gear fc should be aggregated");
    assert.ok(fromInt64(pb.l2o3ver_fc) > 0, "lover fc should be aggregated");
    assert.ok(fromInt64(pb.h2e3nshin_fc) > 0, "henshin fc should be aggregated");
    assert.ok(fromInt64(pb.f2c) > fromInt64(pb.h2e3ro_fc), "total fc should exceed hero fc");

    assert.equal((await call(11115, { c2h3arge_id: 100001 })).res.c2o3de, 1);
    assert.equal((await call(11115, { c2h3arge_id: 999999999 })).res.c2o3de, 0);
    assert.equal((await call(11121, { client_flag: 1 })).res.is_check, 0);
    assert.equal((await call(11125)).res.status, 0);
    assert.equal((await call(11126)).res.code, 1);
    assert.equal((await call(11724)).res.c2o3de, 1);

    // 11307 碎片合成真实英雄
    const comb1 = config.get("c4o5mb_cfg")["1"];
    const firstShard = Object.values(comb1).find((r) => r && Number(r.n2u3m) > 0);
    const shardItem = addBagItem(p1.state.core, firstShard.i2t3em_id, firstShard.n2u3m, config);
    const heroCountBefore = p1.state.core.heroes.list.length;
    const combRes = await call(11307, { l2i3st: [{ i2d: shardItem.i2d, n2u3m: 1 }] });
    assert.equal(combRes.res.c2o3de, 1, JSON.stringify(combRes.res));
    assert.equal(p1.state.core.heroes.list.length, heroCountBefore + 1);
    assert.equal(bagCount(p1.state.core, firstShard.i2t3em_id), 0);

    // 11308 当前配置不可出售 -> 安全拒绝不删道具
    const bagBefore = p1.state.core.bag.items[0];
    const numBefore = bagBefore.n2u3m;
    const sellRes = await call(11308, { t2y3pe: 2, l2i3st: [{ i2d: bagBefore.i2d, n2u3m: 1 }] });
    assert.equal(sellRes.res.i2d.length, 0);
    assert.equal(bagBefore.n2u3m, numBefore);

    // 11310 道具合成（c4o5mb_cfg[3]）
    const recipe = Object.values(config.get("c4o5mb_cfg")["3"])[0];
    addBagItem(p1.state.core, recipe.b2a3se_id, recipe.n2u3m, config);
    addCurrency(p1.state.core, "c2o3in", recipe.c2o3in + 100);
    const c11310 = await call(11310, { l2i3st: [{ c2o3mbine_bid: recipe.c2o3mb_id, n2u3m: 1 }] });
    assert.equal(c11310.res.c2o3de, 1, JSON.stringify(c11310.res));
    assert.ok(bagCount(p1.state.core, recipe.c2o3mb_id) >= 1);

    // 11720 CDK 幂等
    assert.equal((await call(11720, { k2e3y: "INVALID" })).res.c2o3de, 0);
    const goldCdkBefore = getCurrency(p1.state.core, "g2o3ld");
    assert.equal((await call(11720, { k2e3y: "welcome2026" })).res.c2o3de, 1);
    assert.equal(getCurrency(p1.state.core, "g2o3ld"), goldCdkBefore + 500);
    assert.equal((await call(11720, { k2e3y: "WELCOME2026" })).res.c2o3de, 0);

    // 17103/17101/17199/17104
    assert.equal((await call(17103, { p2o3pup_id: 2, a2r3g: 1 })).res.c2o3de, 1);
    assert.equal((await call(17101, { l2i3st: [{ a2r3g: 2 }] })).res.l2i3st[0].a2r3g, "1");
    assert.ok((await call(17199)).res.l2i3st.some((x) => x.a2r3g === "2:1"));
    const r17104 = await call(17104, { t2o3ken: "tok-test-123" });
    assert.equal(r17104.res, null);
    assert.equal(p1.state.miscExt.player.pushToken, "tok-test-123");
  });

  await t.test("福利/点金/英雄集结/累充/单骑救主/找回/旧版协议", async () => {
    // 22203 点金：免费 type=1 与付费 type=2
    const coin0 = getCurrency(p1.state.core, "c2o3in");
    const gh1 = await call(22203, { t2y3pe: 1 });
    assert.equal(gh1.res.r2e3s, 1);
    assert.ok(getCurrency(p1.state.core, "c2o3in") > coin0);
    assert.equal((await call(22203, { t2y3pe: 1 })).res.r2e3s, 0);

    const gold0 = getCurrency(p1.state.core, "g2o3ld");
    const gh2 = await call(22203, { t2y3pe: 2 });
    assert.equal(gh2.res.r2e3s, 1);
    assert.equal(getCurrency(p1.state.core, "g2o3ld"), gold0 - 20);

    // 22235/22236 英雄集结
    const haRead = await call(22235);
    assert.equal(haRead.res.day, 1);
    const haClaim = await call(22236);
    assert.equal(haClaim.res.res, 1);
    assert.deepEqual(haClaim.res.reward.map((r) => r.id), [1]);
    assert.equal((await call(22236)).res.res, 0);

    // 21102/21103 旧版累充
    assert.equal((await call(21102)).res.a2c3c_charge, 0);
    assert.equal((await call(21103, { r2e3ward_id: 1 })).res.c2o3de, 0);
    p1.state.core.chargeGold = 100;
    assert.equal((await call(21103, { r2e3ward_id: 1 })).res.c2o3de, 1);
    assert.equal((await call(21103, { r2e3ward_id: 1 })).res.c2o3de, 0);
    assert.equal((await call(21102)).res.r2e3ward_list.length, 1);

    // 23145/23146/23147 单骑救主
    assert.equal((await call(23145)).res.m2a3x_score, 0);
    assert.equal((await call(23146, { s2c3ore: -5 })).res.c2o3de, 0);
    const srSub = await call(23146, { s2c3ore: 90 });
    assert.equal(srSub.res.c2o3de, 1);
    assert.equal(srSub.res.t2o3day_score, 90);
    assert.equal((await call(23147, { i2d: 1 })).res.c2o3de, 1);
    assert.equal((await call(23147, { i2d: 1 })).res.c2o3de, 0);
    assert.equal((await call(23147, { i2d: 4 })).res.c2o3de, 0);

    // 27501/27502/27503/27504 资源找回
    assert.deepEqual((await call(27501)).res.l2i3st, []);
    assert.deepEqual((await call(27503)).res.l2i3st, []);
    assert.deepEqual((await call(27504)).res.l2i3st, []);
    assert.equal((await call(27502, { s2e3c: 100, i2d: 1, a2r3g: 0 })).res.c2o3de, 0);
    const futureSec = Math.floor(Date.now() / 1000) + 3600;
    p1.state.miscExt.welfare.retrieve.guaji.push({
      s2e3c: 12345,
      d2a3y: 1,
      e2x3pire_sec: futureSec,
      l2o3ss: [{ g2o3ods_id: 1, n2u3m: 10 }],
      a2w3ard: [{ g2o3ods_id: 2, n2u3m: 1000 }],
      g2u3ard_id: 1,
      w2o3rld_count: 0,
      i2s3_privilege: 0,
      g2u3ard_rate: 0,
      v2i3p_rate: 0,
      l2e3ft_free_times: 1,
      l2e3ft_buy_count: 0,
      h2a3d_buy_count: 0,
    });
    assert.equal((await call(27501)).res.l2i3st.length, 1);
    const retOk = await call(27502, { s2e3c: 12345, i2d: 1, a2r3g: 0 });
    assert.equal(retOk.res.c2o3de, 1);
    assert.equal((await call(27502, { s2e3c: 12345, i2d: 1, a2r3g: 0 })).res.c2o3de, 0);

    // 其余旧版/无回包 ack
    assert.equal((await call(21106)).res.o2p3en_status, 1);
    assert.equal((await call(21107, { r2e3ward_id: 1 })).res.c2o3de, 0);
    assert.equal((await call(21206, { s2h3op_id: 3 })).res, null);
    assert.equal((await call(22208)).res, null);
    assert.equal((await call(23126)).res.d2a3ily_num, 3);
    assert.equal((await call(23127, { c2o3unt: 2 })).res.c2o3de, 1);
    assert.equal((await call(23127, { c2o3unt: 2 })).res.c2o3de, 0);
    assert.equal((await call(23128)).res.s2c3ore, 0);
    assert.equal((await call(23129, { t2y3pe: 1, c2o3unt: 10 })).res.s2c3ore, 10);
    assert.equal((await call(23130)).res.c2o3de, 1);
    assert.equal((await call(23130)).res.c2o3de, 0);
    assert.equal((await call(23136)).res, null);
    assert.equal((await call(23141)).res.s2t3age, 1);
    assert.equal((await call(23142, { t2i3mes: 1, s2t3age: 1 })).res.t2o3day_times, 1);
    assert.equal((await call(23143, { b2a3se_id: 202020, s2t3age: 1 })).res.s2t3age, 1);
    assert.equal((await call(23144, { g2i3ft_id: 1, s2t3age: 1 })).res.c2o3de, 1);
    assert.equal((await call(23144, { g2i3ft_id: 1, s2t3age: 1 })).res.c2o3de, 0);
    assert.equal((await call(23151, { i2d: 5 })).res.c2o3de, 1);
    assert.equal((await call(23151, { i2d: 5 })).res.c2o3de, 0);
  });

  await t.test("战斗控制与好友切磋回放 30003..30040", async () => {
    assert.equal((await call(30003, { b2a3ttle_type: 1, r2o3und_start: 1, r2o3und_end: 5 })).res.s2k3ip, 0);
    assert.equal((await call(30004, { b2a3ttle_type: 1, r2o3und: 2 })).res.c2u3r_round, 2);
    assert.equal((await call(30005, { b2a3ttle_type: 1, r2o3und: 2 })).res.r2e3s, 1);
    assert.equal((await call(30006, { b2a3ttle_type: 1, r2o3und: 2 })).res.r2e3s, 1);
    assert.equal((await call(30008, { b2a3ttle_type: 1 })).res.c2o3de, 1);
    assert.equal((await call(30003, { b2a3ttle_type: 1, r2o3und_start: 1, r2o3und_end: 5 })).res.s2k3ip, 1);
    assert.ok((await call(30009, { b2a3ttle_type: 1 })).res.u2n3its.length >= 1);
    assert.equal((await call(30010, { b2a3ttle_type: 1 })).res, null);
    assert.deepEqual((await call(30011)).res.l2i3st, []);
    assert.equal((await call(30012, { s2p3eed: 9 })).res.c2o3de, 0);
    assert.equal((await call(30012, { s2p3eed: 2 })).res.c2o3de, 1);
    assert.equal((await call(30013, { b2a3ttle_type: 1, r2o3und: 1 })).res.c2o3de, 1);
    assert.equal((await call(30031, { b2a3ttle_type: 1 })).res.c2o3de, 1);

    const pk = await call(30040, { t2a3r_id: p2.id });
    assert.equal(pk.res.c2o3de, 1);
    assert.equal(pk.res.r2e3sult, 1);
    assert.equal(pk.res.o2b3jects.length, 2);
    assert.ok(pk.all.some((p) => p.id === 30001 && p.decoded.b2a3ttle_type === 2), "30040 should push 30001 Friend_3P2K=2");
    const replayId = pk.res.r2e3play_id;
    const rp = await call(30020, { r2e3play_id: replayId });
    assert.equal(rp.res.r2e3sult, 1);
    assert.equal(rp.res.o2b3jects.length, 2);
    const rpOpen = await call(30021, { r2e3play_id: replayId, c2l3i_code: 3 });
    assert.equal(rpOpen.res.c2o3de, 1);
    assert.equal(rpOpen.res.c2l3i_code, 3);
    assert.ok(rpOpen.all.some((p) => p.id === 30001 && p.decoded.r2e3cord_type === 1), "30021 should push 30001 replay stream");
  });

  await t.test("重启持久化：重开 store 验证全部关键 miscExt 状态保留", async () => {
    store.flush();
    const store2 = createStore({ dataDir, log });
    const loaded = store2.getPlayer(p1.id);
    assert.equal(loaded.state.miscExt.city.prosperityLv, 1);
    assert.equal(loaded.state.miscExt.city.lastViewedAreaId, 2);
    assert.equal(loaded.state.miscExt.city.roadsByType["2"].length, 1);
    assert.equal(loaded.state.miscExt.city.mainEvent.status, 1);
    assert.ok(loaded.state.miscExt.city.mainEvent.bought.includes("1:10101"));
    assert.ok(loaded.state.miscExt.player.redeemedCdks.includes("WELCOME2026"));
    assert.equal(loaded.state.miscExt.player.pushToken, "tok-test-123");
    assert.equal(loaded.state.miscExt.player.pushSwitches["2"], 1);
    assert.equal(loaded.state.miscExt.welfare.singleRider.maxScore, 90);
    assert.deepEqual(loaded.state.miscExt.welfare.singleRider.claimed, [1]);
    assert.deepEqual(loaded.state.miscExt.welfare.heroAssemble.claimed, [1]);
    assert.equal(loaded.state.miscExt.battle.speed, 2);
    assert.ok(Object.keys(loaded.state.miscExt.battle.replays).length === 1);
    // 验证没有任何 handler 异常或编解码错误
    assert.deepEqual(errors, []);
    // 确认 5 个无 s1toc2 ID 均在注册表内
    for (const id of NO_S2C_IDS) assert.equal(dispatch.handlers.has(id), true);
  });
});

function toIntSafe(v) {
  return Number.isFinite(Number(v)) ? Math.trunc(Number(v)) : 0;
}
