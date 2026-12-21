// 运营活动核心 A 批测试（65 个基础协议 + 10 个 act-core-a-missing.js 补充协议 = 75 个协议）。
// 覆盖：全量注册与路径/状态分布、75 协议 C→S/S→C 真实编解码往返、客户端硬约束校验、
// 核心有状态业务流程（扣费/发奖/幂等/边界/溢出防护/联动任务/跨玩家排行）、以及重启持久化验证。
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
import { createSessionHub } from "../../src/ws/hub.js";
import { createScheduler } from "../../src/systems/scheduler.js";
import actCoreA from "../../src/systems/activities/act-core-a.js";
import { ensureCore, addBagItem, bagCount, addCurrency, getCurrency, addHeroByBase } from "../../src/systems/core/state.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(__dirname, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");

const CORE_IDS = [
  11130, 11131, 11132, 12085, 22210, 23149, 23401, 23409,
  23413, 23414, 23415, 23416, 23417, 23418, 23419, 23421,
  23422, 23425, 23426, 23427, 23428, 23429, 23430, 23431,
  23433, 23436, 23437, 23438, 23440, 23441, 23442, 23443,
  23445, 23446, 23447, 23448, 23449, 23450, 23451, 23458,
  23460, 23461, 23463, 23464, 23465, 23466, 23467, 23469,
  23470, 23471, 23474, 23475, 23476, 23477, 23478, 23479,
  23480, 23481, 23483, 23484, 23485, 23486, 23487, 23488,
  23489,
];

const MISSING_IDS = [
  23403, 23410, 23411, 23434, 23435, 23452, 23495, 23496,
  23498, 23499,
];

const ALL_IDS = [...CORE_IDS, ...MISSING_IDS].sort((a, b) => a - b);

function makeSampleCs(fields) {
  const out = {};
  for (const f of fields || []) {
    if (f.type === "array") out[f.name] = [];
    else if (f.type === "string") out[f.name] = "";
    else if (f.type === "int64") out[f.name] = "0~0";
    else out[f.name] = 0;
  }
  return out;
}

function makeHarness(dataDir, protocol, config) {
  const logs = [];
  const log = (m) => logs.push(String(m));
  const store = createStore({ dataDir, log });
  const dispatch = createDispatcher({ protocol, store, config, log });
  return { logs, log, store, dispatch };
}

function makeSession(protocol, account, player) {
  const sent = [];
  const session = {
    uid: String(player.uid),
    account,
    player,
    send(id, obj) {
      const fields = protocol.s1toc2.get(id);
      assert.ok(fields, `s1toc2 missing for ${id}`);
      const bytes = encodeFields(fields, obj);
      sent.push({ id, decoded: decodeFields(fields, bytes) });
    },
  };
  async function call(dispatch, id, data = {}) {
    sent.length = 0;
    const csFields = protocol.c1tos2.get(id);
    assert.ok(csFields, `c1tos2 missing for ${id}`);
    const csDecoded = decodeFields(csFields, encodeFields(csFields, data));
    await dispatch.handle(session, id, csDecoded);
    const resp = sent.find((m) => m.id === id);
    assert.ok(resp, `id ${id} produced no response`);
    return { decoded: resp.decoded, pushes: sent.filter((m) => m.id !== id), all: sent.slice() };
  }
  return { session, sent, call };
}

test("systems/activities/act-core-a: 75 协议注册、编解码往返、业务流与持久化", async (t) => {
  const protocol = loadProtocol(PROTO_PATH);
  const config = await loadConfigs(PROJECT_ROOT);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-act-core-a-test-"));
  t.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  const { log, store, dispatch } = makeHarness(dataDir, protocol, config);
  const count = await actCoreA.register(dispatch, { protocol, store, config, log });

  await t.test("注册数量、路径与状态分布正确（65 + 10 = 75，65 implemented + 10 partial）", () => {
    assert.equal(count, 75);
    assert.equal(dispatch.handlers.size, 75);
    let implCount = 0;
    let partialCount = 0;
    for (const id of CORE_IDS) {
      assert.ok(dispatch.handlers.has(id), `missing core handler ${id}`);
      const meta = dispatch.metas.get(id);
      assert.equal(meta.path, "systems/activities/act-core-a.js", `wrong path for ${id}`);
      if (meta.status === "implemented") implCount++;
      else if (meta.status === "partial") partialCount++;
      else assert.fail(`unexpected status ${meta.status} for ${id}`);
    }
    for (const id of MISSING_IDS) {
      assert.ok(dispatch.handlers.has(id), `missing supplemental handler ${id}`);
      const meta = dispatch.metas.get(id);
      assert.equal(meta.path, "systems/activities/act-core-a-missing.js", `wrong path for ${id}`);
      if (meta.status === "implemented") implCount++;
      else if (meta.status === "partial") partialCount++;
      else assert.fail(`unexpected status ${meta.status} for ${id}`);
    }
    assert.equal(implCount, 65);
    assert.equal(partialCount, 10);
    t.diagnostic(`registered=${count} implemented=${implCount} partial=${partialCount}`);
  });

  const accA = store.getOrCreateAccount("u_act_a", { name: "A" });
  const playerA = store.createPlayer(accA.uid, { name: "测试玩家甲", sex: 1 });
  playerA.level = 15;
  ensureCore(playerA, config);
  store.savePlayer(playerA);
  const sA = makeSession(protocol, accA, playerA);

  await t.test("75 协议全量 C→S / S→C 编解码往返", async () => {
    for (const id of ALL_IDS) {
      const sample = makeSampleCs(protocol.c1tos2.get(id));
      const { decoded } = await sA.call(dispatch, id, sample);
      assert.equal(typeof decoded, "object", `bad reply object for ${id}`);
    }
  });

  await t.test("23484/23485 零次抽奖玩家不上榜且不预览第一名奖励", async () => {
    const rk0 = (await sA.call(dispatch, 23484, { a2c3tivity_id: 10010240 })).decoded;
    assert.equal(rk0.s2e3lf_rank, 0);
    assert.equal(rk0.s2e3lf_val, 0);
    assert.equal(rk0.l2i3st.length, 0);
    const rw0 = (await sA.call(dispatch, 23485, { a2c3tivity_id: 10010240 })).decoded;
    assert.equal(rw0.s2e3lf_reward.length, 0);
  });

  // 使用全新角色做确定性业务状态测试
  const accB = store.getOrCreateAccount("u_act_b", { name: "B" });
  const playerB = store.createPlayer(accB.uid, { name: "测试玩家乙", sex: 2 });
  playerB.level = 20;
  const { core } = ensureCore(playerB, config);
  addCurrency(core, "g2o3ld", 10000);
  addBagItem(core, 80110100, 1000, config); // 限时兑换券
  addBagItem(core, 20210100, 20, config);   // 翻格子/招募道具
  addBagItem(core, 20210600, 10, config);   // 心愿招募券
  addBagItem(core, 20300001, 200000, config); // 节日商店代币
  const extraHero = addHeroByBase(config, core, 103010, 5);
  assert.ok(extraHero, "failed to seed 5-star hero 103010");
  store.savePlayer(playerB);
  const sB = makeSession(protocol, accB, playerB);

  await t.test("23401/23447/23458/23461/23463/23479 满足客户端 bc1eHdTp 与硬约束", async () => {
    const r23401 = (await sB.call(dispatch, 23401)).decoded;
    assert.ok(r23401.a2c3tivity_list.length >= 22);
    const typeById = new Map(r23401.a2c3tivity_list.map((a) => [`${a.a2c3tivity_id}:${a.t2y3pe}`, a]));
    assert.ok(typeById.has("10000010:2"), "upStar must use bc1eHdTp=2");
    assert.ok(typeById.has("10000030:3"), "tax must use bc1eHdTp=3");
    assert.ok(typeById.has("10000040:4"), "timeExchange must use bc1eHdTp=4");
    assert.ok(typeById.has("10000050:5"), "newSerGift must use bc1eHdTp=5");
    assert.ok(typeById.has("10000020:6"), "limitBuy must use bc1eHdTp=6");
    assert.ok(typeById.has("10000060:8"), "sevenDay must use bc1eHdTp=8");
    assert.ok(typeById.has("10011100:9"), "actOrder must use bc1eHdTp=9");
    assert.ok(typeById.has("10000130:10"), "newSerAct must use bc1eHdTp=10");
    assert.ok(typeById.has("10000070:11"), "levGift must use bc1eHdTp=11");
    assert.ok(typeById.has("10000080:13"), "rcgRank must use bc1eHdTp=13");
    assert.ok(typeById.has("10010220:14"), "gaSign must use bc1eHdTp=14");
    assert.ok(typeById.has("10010150:15"), "pubRecruit must use bc1eHdTp=15");
    assert.ok(typeById.has("10000090:16"), "claw must use bc1eHdTp=16");
    assert.ok(typeById.has("10011390:18"), "sevenHero must use bc1eHdTp=18");
    assert.ok(typeById.has("10000140:19"), "actGiveMc must use bc1eHdTp=19");
    assert.ok(typeById.has("10000110:20"), "dig must use bc1eHdTp=20");
    assert.ok(typeById.has("10010210:21"), "luckWish must use bc1eHdTp=21");
    assert.ok(typeById.has("10010230:23"), "guess must use bc1eHdTp=23");
    assert.ok(typeById.has("10010240:24"), "enRecruit must use bc1eHdTp=24");
    assert.ok(typeById.has("10010250:25"), "nationalShop must use bc1eHdTp=25");
    assert.ok(typeById.has("10020260:26"), "enTask must use bc1eHdTp=26");
    assert.ok(typeById.has("10000120:27"), "tjjl must use bc1eHdTp=27");
    for (const a of r23401.a2c3tivity_list) {
      assert.doesNotThrow(() => JSON.parse(a.a2r3g_json));
      assert.ok(a.e2n3trance === 101 || a.e2n3trance === 9001, `bad entrance ${a.e2n3trance}`);
    }
    const r23447 = (await sB.call(dispatch, 23447, { a2c3tivity_id: 10010150 })).decoded;
    assert.ok(String(r23447.i2d).startsWith("1"));
    assert.ok(r23447.p2o3ol.length > 0);
    const r23458 = (await sB.call(dispatch, 23458, { a2c3tivity_id: 10011390 })).decoded;
    assert.ok(r23458.l2i3st.length > 0 && r23458.l2i3st[0].p2r3eview > 0);
    const r23461 = (await sB.call(dispatch, 23461, { a2c3tivity_id: 10000140 })).decoded;
    assert.equal(r23461.l2i3st.length, 7);
    assert.equal(r23461.l2i3st[0].c2h3arge_id, 121001);
    assert.equal(r23461.l2i3st[0].p2r3eview, 105010);
    const r23463 = (await sB.call(dispatch, 23463, { a2c3tivity_id: 10000110 })).decoded;
    assert.ok(r23463.l2o3ss.length > 0);
    const r23479 = (await sB.call(dispatch, 23479, { a2c3tivity_id: 10010240 })).decoded;
    assert.ok(r23479.i2t3em_loss.length > 0 && r23479.p2o3ol.length > 0);
  });

  await t.test("11130-11132 账号返利绑定幂等、领取与幂等", async () => {
    const bind = (await sB.call(dispatch, 11132)).decoded;
    assert.equal(bind.code, 1);
    const bindDup = (await sB.call(dispatch, 11132)).decoded;
    assert.equal(bindDup.code, 0);
    const info1 = (await sB.call(dispatch, 11130)).decoded;
    assert.equal(info1.open_status, 1);
    const tier1 = info1.list.find((x) => x.gift_id === 1);
    assert.equal(tier1.free_statue, 1);
    const before = bagCount(core, 9999995);
    const claim1 = (await sB.call(dispatch, 11131, { normal: [{ id: 1 }], charge: [] })).decoded;
    assert.equal(claim1.code, 1);
    assert.ok(bagCount(core, 9999995) > before);
    const claimDup = (await sB.call(dispatch, 11131, { normal: [{ id: 1 }], charge: [] })).decoded;
    assert.equal(claimDup.code, 0);
    const info2 = (await sB.call(dispatch, 11130)).decoded;
    assert.equal(info2.list.find((x) => x.gift_id === 1).free_statue, 2);
  });

  await t.test("12085 英雄置换拦截锁定英雄、真实修改并扣减次数", async () => {
    const hero0 = core.heroes.list[0];
    const target = hero0.b2a3se_id === 101010 ? 202020 : 101010;
    const same = (await sB.call(dispatch, 12085, { i2d: 1, h2e3ro_id: hero0.i2d, t2a3rget_base_id: hero0.b2a3se_id })).decoded;
    assert.equal(same.c2o3de, 0);
    hero0.l2o3ck = 1;
    assert.equal((await sB.call(dispatch, 12085, { i2d: 1, h2e3ro_id: hero0.i2d, t2a3rget_base_id: target })).decoded.c2o3de, 0);
    hero0.l2o3ck = 0;
    const ok = (await sB.call(dispatch, 12085, { i2d: 1, h2e3ro_id: hero0.i2d, t2a3rget_base_id: target })).decoded;
    assert.equal(ok.c2o3de, 1);
    assert.equal(ok.t2a3rget_base_id, target);
    assert.equal(hero0.b2a3se_id, target);
  });

  await t.test("22210 合服福利（真实 w4e5lfare_cfg[7] 奖励与 t2y3pe）& 23149 一次性福利幂等", async () => {
    const matBefore = bagCount(core, 20110101);
    const w1 = (await sB.call(dispatch, 22210, { i2d: 1 })).decoded;
    assert.equal(w1.c2o3de, 1);
    assert.equal(w1.t2y3pe, 1);
    assert.equal(bagCount(core, 20110101), matBefore + 1000);
    assert.equal((await sB.call(dispatch, 22210, { i2d: 1 })).decoded.c2o3de, 0);
    assert.equal((await sB.call(dispatch, 22210, { i2d: 9999 })).decoded.c2o3de, 0);

    // 23461 同步 22210 领取（id=1）及 economy.recharge.purchased（121002 -> id=2）
    if (!playerB.state.economy) playerB.state.economy = {};
    if (!playerB.state.economy.recharge) playerB.state.economy.recharge = { purchased: {} };
    playerB.state.economy.recharge.purchased["121002"] = 1;
    const gm = (await sB.call(dispatch, 23461, { a2c3tivity_id: 10000140 })).decoded;
    assert.ok(gm.r2e3ward.some((x) => x.i2d === 1), "23461 should mirror 22210 claim for sheet 7");
    assert.ok(gm.r2e3ward.some((x) => x.i2d === 2), "23461 should sync recharge purchased 121002");

    const gBefore2 = getCurrency(core, "g2o3ld");
    assert.equal((await sB.call(dispatch, 23149, { i2d: 1 })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23149, { i2d: 1 })).decoded.c2o3de, 0);
    assert.equal(getCurrency(core, "g2o3ld"), gBefore2 + 100);
  });

  await t.test("23413-23415 升星活动禁用列表语义、选将锁定与领奖", async () => {
    const pre = (await sB.call(dispatch, 23413, { a2c3tivity_id: 10000010 })).decoded;
    assert.equal(pre.l2i3mit_star, 5);
    assert.deepEqual(pre.l2i3mit_ids, []); // 客户端视为禁用列表，不应包含正常五星英雄
    const tier2 = pre.l2i3st.find((x) => x.i2d === 2);
    assert.equal(tier2.c2h3arge_id, 108101); // 真实 c4h5arge_cfg[1] 自选升星（6元）
    assert.equal(tier2.m2o3ney, 6);
    assert.equal(tier2.b2u3y, 0);
    if (!playerB.state.economy) playerB.state.economy = {};
    if (!playerB.state.economy.recharge) playerB.state.economy.recharge = { purchased: {} };
    playerB.state.economy.recharge.purchased["108101"] = 1;
    const prePaid = (await sB.call(dispatch, 23413, { a2c3tivity_id: 10000010 })).decoded;
    assert.equal(prePaid.l2i3st.find((x) => x.i2d === 2).b2u3y, 1);
    const heroCfg = config.get("h4e5ro_cfg")["2"];
    const lowStar = Object.values(heroCfg).find((h) => Number(h.s2t3ar_first) > 0 && Number(h.s2t3ar_first) < 5);
    if (lowStar) {
      assert.equal((await sB.call(dispatch, 23414, { a2c3tivity_id: 10000010, b2a3se_id: Number(lowStar.b2a3se_id) })).decoded.c2o3de, 0);
    }
    assert.equal((await sB.call(dispatch, 23414, { a2c3tivity_id: 10000010, b2a3se_id: 103010 })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23414, { a2c3tivity_id: 10000010, b2a3se_id: 103020 })).decoded.c2o3de, 0);
    const info = (await sB.call(dispatch, 23413, { a2c3tivity_id: 10000010 })).decoded;
    assert.equal(info.b2a3se_id, 103010);
    assert.ok(info.c2u3r_star >= 5);
    assert.equal((await sB.call(dispatch, 23415, { a2c3tivity_id: 10000010, a2w3ard_id: 1 })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23415, { a2c3tivity_id: 10000010, a2w3ard_id: 1 })).decoded.c2o3de, 0);
  });

  await t.test("23416-23417 限时礼包 & 23425-23426 新服礼包（含跨类型防越权）", async () => {
    const lb = (await sB.call(dispatch, 23416, { a2c3tivity_id: 10000020 })).decoded;
    assert.ok(lb.l2i3st.some((g) => g.g2i3ft_id === 1001));
    // 禁止用 23417 领 type=3 的新服礼包 2001
    assert.equal((await sB.call(dispatch, 23417, { a2c3tivity_id: 10000020, g2i3ft_id: 2001 })).decoded.c2o3de, 0);
    assert.equal((await sB.call(dispatch, 23417, { a2c3tivity_id: 10000020, g2i3ft_id: 1001 })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23417, { a2c3tivity_id: 10000020, g2i3ft_id: 1001 })).decoded.c2o3de, 0);
    assert.equal((await sB.call(dispatch, 23417, { a2c3tivity_id: 10000020, g2i3ft_id: 1002 })).decoded.c2o3de, 0);

    const nsg = (await sB.call(dispatch, 23425, { a2c3tivity_id: 10000050 })).decoded;
    assert.ok(nsg.l2i3st.some((g) => g.g2i3ft_id === 2001));
    // 禁止用 23426 领 type=6 的限时礼包 1001
    assert.equal((await sB.call(dispatch, 23426, { a2c3tivity_id: 10000050, g2i3ft_id: 1001 })).decoded.c2o3de, 0);
    assert.equal((await sB.call(dispatch, 23426, { a2c3tivity_id: 10000050, g2i3ft_id: 2001 })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23426, { a2c3tivity_id: 10000050, g2i3ft_id: 2001 })).decoded.c2o3de, 0);
  });

  await t.test("23418-23419 征税任务进度与领奖", async () => {
    assert.equal((await sB.call(dispatch, 23419, { a2c3tivity_id: 10000030, t2a3sk_id: 1 })).decoded.c2o3de, 0);
    playerB.state.activities.coreA.tax["10000030"].times = 5;
    store.savePlayer(playerB);
    assert.equal((await sB.call(dispatch, 23419, { a2c3tivity_id: 10000030, t2a3sk_id: 1 })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23419, { a2c3tivity_id: 10000030, t2a3sk_id: 1 })).decoded.c2o3de, 0);
  });

  await t.test("23421-23422 限时兑换扣券限购边界 & 23477-23478 节日商店边界", async () => {
    assert.equal((await sB.call(dispatch, 23422, { a2c3tivity_id: 10000040, g2o3ods_id: 3, t2i3mes: 10000 })).decoded.c2o3de, 0);
    const tBefore = bagCount(core, 80110100);
    const ex = (await sB.call(dispatch, 23422, { a2c3tivity_id: 10000040, g2o3ods_id: 3, t2i3mes: 1 })).decoded;
    assert.equal(ex.c2o3de, 1);
    assert.equal(bagCount(core, 80110100), tBefore - 160);

    assert.equal((await sB.call(dispatch, 23478, { a2c3tivity_id: 10010250, s2h3op_id: 101, n2u3m: 10000 })).decoded.c2o3de, 0);
    const nBefore = bagCount(core, 20300001);
    const nsBuy = (await sB.call(dispatch, 23478, { a2c3tivity_id: 10010250, s2h3op_id: 101, n2u3m: 1 })).decoded;
    assert.equal(nsBuy.c2o3de, 1);
    assert.equal(bagCount(core, 20300001), nBefore - 100000);
    assert.equal((await sB.call(dispatch, 23478, { a2c3tivity_id: 10010250, s2h3op_id: 101, n2u3m: 1 })).decoded.c2o3de, 0);
  });

  await t.test("23427-23429/23438 七日庆典（对齐客户端 type=1 任务 / type=2 目标）", async () => {
    const sd = (await sB.call(dispatch, 23427, { a2c3tivity_id: 10000060 })).decoded;
    assert.ok(sd.l2i3st.length >= 4 && sd.t2a3rget_list.length > 0);
    assert.equal((await sB.call(dispatch, 23428, { a2c3tivity_id: 10000060, t2y3pe: 3, i2d: 101 })).decoded.c2o3de, 0);
    assert.equal((await sB.call(dispatch, 23428, { a2c3tivity_id: 10000060, t2y3pe: 1, i2d: 1 })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23428, { a2c3tivity_id: 10000060, t2y3pe: 2, i2d: 101 })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23428, { a2c3tivity_id: 10000060, t2y3pe: 2, i2d: 101 })).decoded.c2o3de, 0);
    const gBefore = getCurrency(core, "g2o3ld");
    assert.equal((await sB.call(dispatch, 23429, { a2c3tivity_id: 10000060, g2i3ft_id: 3 })).decoded.c2o3de, 1);
    assert.equal(getCurrency(core, "g2o3ld"), gBefore - 200);
    const delta = (await sB.call(dispatch, 23438, { a2c3tivity_id: 10000060 })).decoded;
    assert.ok(delta.c2h3ange_list.length > 0);
  });

  await t.test("23430/23431/23433 活动战令领奖与购买经验", async () => {
    const ord = (await sB.call(dispatch, 23430, { a2c3tivity_id: 10011100 })).decoded;
    assert.equal(ord.e2x3p, 100);
    const cl = (await sB.call(dispatch, 23431, { a2c3tivity_id: 10011100, n2o3rmal: [{ i2d: 1 }], c2h3arge: [] })).decoded;
    assert.equal(cl.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23431, { a2c3tivity_id: 10011100, n2o3rmal: [{ i2d: 1 }], c2h3arge: [] })).decoded.c2o3de, 0);
    const gBefore = getCurrency(core, "g2o3ld");
    assert.equal((await sB.call(dispatch, 23433, { a2c3tivity_id: 10011100, b2u3y_num: 2 })).decoded.c2o3de, 1);
    assert.ok(getCurrency(core, "g2o3ld") < gBefore);
    const ord2 = (await sB.call(dispatch, 23430, { a2c3tivity_id: 10011100 })).decoded;
    assert.equal(ord2.e2x3p, 120);
  });

  await t.test("23434-23435 开服狂欢（xfkzctrl）任务达标、领奖、推送与总奖励", async () => {
    const info0 = (await sB.call(dispatch, 23434, { a2c3tivity_id: 10000130 })).decoded;
    assert.equal(info0.l2i3st.length, 3);
    assert.equal(info0.m2a3x_val, 3);
    // 等级 20 对应主线关 >= 101005，签到默认 >= 1；充值未达 60 -> v2a3l = 2
    assert.equal(info0.l2i3st.find((x) => x.g2i3ft_id === 1).s2t3atue, 1);
    assert.equal(info0.l2i3st.find((x) => x.g2i3ft_id === 2).s2t3atue, 1);
    assert.equal(info0.l2i3st.find((x) => x.g2i3ft_id === 3).s2t3atue, 0);
    assert.equal(info0.s2t3atue, 0);
    assert.equal((await sB.call(dispatch, 23435, { a2c3tivity_id: 10000130, t2y3pe: 1, i2d: 1 })).decoded.c2o3de, 0);

    const cl1 = await sB.call(dispatch, 23435, { a2c3tivity_id: 10000130, t2y3pe: 0, i2d: 1 });
    assert.equal(cl1.decoded.c2o3de, 1);
    assert.ok(cl1.pushes.some((p) => p.id === 23434), "23435 should push refreshed 23434");
    assert.equal((await sB.call(dispatch, 23435, { a2c3tivity_id: 10000130, t2y3pe: 0, i2d: 1 })).decoded.c2o3de, 0);

    // 补足累计充值条件并领总大奖
    if (!playerB.state.economy) playerB.state.economy = {};
    if (!playerB.state.economy.__core) playerB.state.economy.__core = {};
    playerB.state.economy.__core.chargeGold = 60;
    store.savePlayer(playerB);
    const info1 = (await sB.call(dispatch, 23434, { a2c3tivity_id: 10000130 })).decoded;
    assert.equal(info1.s2t3atue, 1);
    const grand = (await sB.call(dispatch, 23435, { a2c3tivity_id: 10000130, t2y3pe: 1, i2d: 1 })).decoded;
    assert.equal(grand.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23435, { a2c3tivity_id: 10000130, t2y3pe: 1, i2d: 1 })).decoded.c2o3de, 0);
    const info2 = (await sB.call(dispatch, 23434, { a2c3tivity_id: 10000130 })).decoded;
    assert.equal(info2.s2t3atue, 2);
    assert.ok(info2.f2i3nish_time > 0);
  });

  await t.test("23436-23437 全服限量等级礼包库存递增", async () => {
    const before = (await sB.call(dispatch, 23436, { a2c3tivity_id: 10000070 })).decoded;
    const prevStock = before.l2i3st.find((x) => x.g2i3ft_id === 1).n2o3w_num;
    assert.equal((await sB.call(dispatch, 23437, { a2c3tivity_id: 10000070, i2d: 1 })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23437, { a2c3tivity_id: 10000070, i2d: 1 })).decoded.c2o3de, 0);
    const after = (await sB.call(dispatch, 23436, { a2c3tivity_id: 10000070 })).decoded;
    assert.equal(after.l2i3st.find((x) => x.g2i3ft_id === 1).n2o3w_num, prevStock + 1);
  });

  await t.test("23403 活动确认 & 23410-23411 里程碑领奖幂等", async () => {
    assert.equal((await sB.call(dispatch, 23403, { a2c3tivity_id: 0 })).decoded.c2o3de, 0);
    assert.equal((await sB.call(dispatch, 23403, { a2c3tivity_id: 10000130 })).decoded.c2o3de, 1);

    const m0 = (await sB.call(dispatch, 23410, { a2c3tivity_id: 10000130 })).decoded;
    assert.ok(m0.i2d3s.some((x) => x.i2d === 1));
    assert.equal((await sB.call(dispatch, 23411, { a2c3tivity_id: 10000130, i2d: 99 })).decoded.c2o3de, 0);
    assert.equal((await sB.call(dispatch, 23411, { a2c3tivity_id: 10000130, i2d: 1 })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23411, { a2c3tivity_id: 10000130, i2d: 1 })).decoded.c2o3de, 0);
    const m1 = (await sB.call(dispatch, 23410, { a2c3tivity_id: 10000130 })).decoded;
    assert.ok(m1.r2e3ward.some((x) => x.i2d === 1));
  });

  await t.test("23445-23446 节日签到位图与防提前领取", async () => {
    assert.equal((await sB.call(dispatch, 23446, { a2c3tivity_id: 10010220, d2a3y: 2 })).decoded.c2o3de, 0);
    const s1 = (await sB.call(dispatch, 23446, { a2c3tivity_id: 10010220, d2a3y: 1 })).decoded;
    assert.equal(s1.c2o3de, 1);
    assert.equal(s1.d2o3ne, 1);
    assert.equal((await sB.call(dispatch, 23446, { a2c3tivity_id: 10010220, d2a3y: 1 })).decoded.c2o3de, 0);
  });

  await t.test("23447-23449/23460 心愿招募切换UP、抽卡与礼包", async () => {
    const info = (await sB.call(dispatch, 23447, { a2c3tivity_id: 10010150 })).decoded;
    const secondHero = info.p2o3ol[1]?.b2a3se_id;
    assert.ok(secondHero);
    assert.equal((await sB.call(dispatch, 23460, { a2c3tivity_id: 10010150, i2d: secondHero })).decoded.c2o3de, 1);
    const draw = (await sB.call(dispatch, 23448, { a2c3tivity_id: 10010150, t2y3pe: 2 })).decoded;
    assert.equal(draw.c2o3de, 1);
    assert.equal(draw.t2i3mes, 10);
    const freeGift = info.l2i3st.find((g) => g.c2h3arge_id === 0);
    assert.ok(freeGift);
    assert.equal((await sB.call(dispatch, 23449, { a2c3tivity_id: 10010150, g2i3ft_id: freeGift.g2i3ft_id })).decoded.c2o3de, 1);
    // 禁止用 23449 领非 type=15 的礼包 1001
    assert.equal((await sB.call(dispatch, 23449, { a2c3tivity_id: 10010150, g2i3ft_id: 1001 })).decoded.c2o3de, 0);
  });

  await t.test("23450-23452 抓娃娃自选大奖、不放回抽取与递增消耗", async () => {
    assert.equal((await sB.call(dispatch, 23452, { a2c3tivity_id: 10000090, o2p3tional: 99 })).decoded.c2o3de, 0);
    assert.equal((await sB.call(dispatch, 23452, { a2c3tivity_id: 10000090, o2p3tional: 2 })).decoded.c2o3de, 1);
    const cInfo = (await sB.call(dispatch, 23450, { a2c3tivity_id: 10000090 })).decoded;
    assert.equal(cInfo.o2p3tional.length, 3);
    const slot8 = cInfo.l2i3st.find((s) => s.p2o3s === 8);
    assert.equal(slot8.g2a3in[0].b2a3se_id, 20210200);
    assert.equal(slot8.g2a3in[0].n2u3m, 5);

    const d1 = (await sB.call(dispatch, 23451, { a2c3tivity_id: 10000090 })).decoded;
    assert.equal(d1.c2o3de, 1);
    assert.equal(d1.l2o3ss_num, 50);
    const gBefore = getCurrency(core, "g2o3ld");
    const d2 = (await sB.call(dispatch, 23451, { a2c3tivity_id: 10000090 })).decoded;
    assert.equal(d2.c2o3de, 1);
    assert.notEqual(d2.p2o3s, d1.p2o3s);
    assert.ok(getCurrency(core, "g2o3ld") < gBefore || d2.p2o3s === 1);
  });

  await t.test("23463-23466/23488 翻格子选奖强制校验、通关领奖与一键翻格", async () => {
    // 第 1 层 keyPos = (1*5)%16+1 = 6
    const flip = (await sB.call(dispatch, 23464, { a2c3tivity_id: 10000110, p2o3s: 6 })).decoded;
    assert.equal(flip.c2o3de, 1);
    assert.equal(flip.c2e3ll, 2);
    // 未选奖励前禁止领奖，防止丢失自选奖励
    assert.equal((await sB.call(dispatch, 23466, { a2c3tivity_id: 10000110, i2d: 1 })).decoded.c2o3de, 0);
    assert.equal((await sB.call(dispatch, 23465, {
      a2c3tivity_id: 10000110,
      i2d: 1,
      s2e3lect_reward: [{ i2t3em_base_id: 1, i2t3em_num: 300 }],
    })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23466, { a2c3tivity_id: 10000110, i2d: 1 })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23466, { a2c3tivity_id: 10000110, i2d: 1 })).decoded.c2o3de, 0);
    const auto = (await sB.call(dispatch, 23488, { a2c3tivity_id: 10000110 })).decoded;
    assert.equal(auto.c2o3de, 1);
    assert.ok(auto.r2e3ward.length > 0);
  });

  await t.test("23469-23471 幸运祈愿每日次数消耗与防提前领大奖", async () => {
    const info = (await sB.call(dispatch, 23469, { a2c3tivity_id: 10010210 })).decoded;
    assert.equal(info.w2i3sh_times, 1);
    const wish = (await sB.call(dispatch, 23470, { a2c3tivity_id: 10010210 })).decoded;
    assert.equal(wish.c2o3de, 1);
    assert.equal(wish.w2i3sh_times, 0);
    assert.equal((await sB.call(dispatch, 23470, { a2c3tivity_id: 10010210 })).decoded.c2o3de, 0);
    assert.equal((await sB.call(dispatch, 23471, { a2c3tivity_id: 10010210 })).decoded.c2o3de, 0);
  });

  await t.test("23474-23476 灯谜答题联动 23481/23483 & 23479-23480/23484-23485 庆典招募排行", async () => {
    assert.equal((await sB.call(dispatch, 23475, { a2c3tivity_id: 10010230, o2r3d: 1, a2n3swer: "   " })).decoded.c2o3de, 0);
    assert.equal((await sB.call(dispatch, 23475, { a2c3tivity_id: 10010230, o2r3d: 1, a2n3swer: "错" })).decoded.c2o3de, 0);
    assert.equal((await sB.call(dispatch, 23475, { a2c3tivity_id: 10010230, o2r3d: 1, a2n3swer: "华" })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23476, { a2c3tivity_id: 10010230, n2u3m: 1 })).decoded.c2o3de, 1);

    const draw10 = (await sB.call(dispatch, 23480, { a2c3tivity_id: 10010240, t2i3mes: 10 })).decoded;
    assert.equal(draw10.c2o3de, 1);
    assert.equal(draw10.c2u3r_times, 10);
    assert.ok(draw10.r2e3ward.some((x) => x.t2i3mes === 10));

    const rk = (await sB.call(dispatch, 23484, { a2c3tivity_id: 10010240 })).decoded;
    assert.equal(rk.s2e3lf_rank, 1);
    assert.equal(rk.s2e3lf_val, 10);
    const rw = (await sB.call(dispatch, 23485, { a2c3tivity_id: 10010240 })).decoded;
    assert.ok(rw.s2e3lf_reward.length > 0);

    const nt = (await sB.call(dispatch, 23481, { a2c3tivity_id: 10020260 })).decoded;
    assert.equal(nt.t2a3sk_info.find((x) => x.i2d === 2).p2r3ocess, 1);
    assert.equal(nt.t2a3sk_info.find((x) => x.i2d === 4).p2r3ocess, 1);
    assert.equal((await sB.call(dispatch, 23483, { a2c3tivity_id: 10020260, t2a3sk_id: 2 })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23483, { a2c3tivity_id: 10020260, t2a3sk_id: 2 })).decoded.c2o3de, 0);
  });

  await t.test("23495/23496/23498/23499 英雄试炼剧情活动、每日次数上限、领奖与排行阵容", async () => {
    const info = (await sB.call(dispatch, 23495, { activity_id: 10000150 })).decoded;
    assert.equal(info.story_list.length, 7);
    assert.ok(info.hero_bid > 0);

    assert.equal((await sB.call(dispatch, 23498, { activity_id: 10000150, day: 7 })).decoded.code, 0);
    assert.equal((await sB.call(dispatch, 23498, { activity_id: 10000150, day: 1 })).decoded.code, 1);
    assert.equal((await sB.call(dispatch, 23498, { activity_id: 10000150, day: 1 })).decoded.code, 0);

    assert.equal((await sB.call(dispatch, 23496, { activity_id: 10000150 })).decoded.times, 1);
    assert.equal((await sB.call(dispatch, 23496, { activity_id: 10000150 })).decoded.times, 2);
    assert.equal((await sB.call(dispatch, 23496, { activity_id: 10000150 })).decoded.times, 3);
    assert.equal((await sB.call(dispatch, 23496, { activity_id: 10000150 })).decoded.code, 0);
    assert.ok(
      Object.keys(playerB.state.miscExt?.battle?.replays || {}).length > 0,
      "23496 should persist simulateBattle replay",
    );

    const board = (await sB.call(dispatch, 23499, { activity_id: 10000150 })).decoded;
    // playerA 在全量往返测试中已挑战过 1 次，此处应包含甲乙两名玩家且按分数降序排列
    assert.equal(board.list.length, 2);
    assert.ok(board.list.some((r) => r.name === "测试玩家乙"));
    assert.ok(board.list.every((r) => r.hero.length > 0 && r.show.length === 3));
    assert.ok(Number(board.list[0].rank_val.split("~")[1]) >= Number(board.list[1].rank_val.split("~")[1]));
  });

  await t.test("23443/23489 排行榜点赞 & 23486-23487 累充豪礼", async () => {
    assert.equal((await sB.call(dispatch, 23489, { a2c3tivity_id: 10000080 })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23489, { a2c3tivity_id: 10000080 })).decoded.c2o3de, 0);
    const r = (await sB.call(dispatch, 23443, { a2c3tivity_id: 10000080 })).decoded;
    assert.equal(r.f2l3ag, 1);

    // 前序 23434-23435 用例已设置 chargeGold=60（可领 1 次）；领完后再领应失败
    assert.equal((await sB.call(dispatch, 23487, { a2c3tivity_id: 10000120 })).decoded.c2o3de, 1);
    assert.equal((await sB.call(dispatch, 23487, { a2c3tivity_id: 10000120 })).decoded.c2o3de, 0);
    playerB.state.activities.coreA.tjjl["10000120"].money = 120;
    store.savePlayer(playerB);
    assert.equal((await sB.call(dispatch, 23487, { a2c3tivity_id: 10000120 })).decoded.c2o3de, 1);
    const tInfo = (await sB.call(dispatch, 23486, { a2c3tivity_id: 10000120 })).decoded;
    assert.equal(tInfo.t2i3mes, 2);
    assert.equal(tInfo.g2e3t_times, 0);
  });

  await t.test("重启持久化：重开 store 后基础与新增协议的玩家态与全服榜均保留", async () => {
    const { store: store2, dispatch: dispatch2, log: log2 } = makeHarness(dataDir, protocol, config);
    const n2 = await actCoreA.register(dispatch2, { protocol, store: store2, config, log: log2 });
    assert.equal(n2, 75);
    const accB2 = store2.getAccount("u_act_b");
    const playerB2 = store2.getPlayer(playerB.id);
    assert.ok(accB2 && playerB2);
    const sB2 = makeSession(protocol, accB2, playerB2);

    const ord = (await sB2.call(dispatch2, 23430, { a2c3tivity_id: 10011100 })).decoded;
    assert.equal(ord.e2x3p, 120);
    const rk = (await sB2.call(dispatch2, 23484, { a2c3tivity_id: 10010240 })).decoded;
    assert.equal(rk.s2e3lf_val, 10);
    const gInfo = (await sB2.call(dispatch2, 23474, { a2c3tivity_id: 10010230 })).decoded;
    assert.ok(gInfo.d2a3y_reward_list.some((x) => x.o2r3d === 1));
    const lg = (await sB2.call(dispatch2, 23436, { a2c3tivity_id: 10000070 })).decoded;
    assert.equal(lg.l2i3st.find((x) => x.g2i3ft_id === 1).s2t3atue, 2);
    const xfkz = (await sB2.call(dispatch2, 23434, { a2c3tivity_id: 10000130 })).decoded;
    assert.equal(xfkz.s2t3atue, 2);
    assert.ok(xfkz.f2i3nish_time > 0);
    const ms = (await sB2.call(dispatch2, 23410, { a2c3tivity_id: 10000130 })).decoded;
    assert.ok(ms.r2e3ward.some((x) => x.i2d === 1));
    const claw = (await sB2.call(dispatch2, 23450, { a2c3tivity_id: 10000090 })).decoded;
    assert.equal(claw.l2i3st.find((s) => s.p2o3s === 8).g2a3in[0].b2a3se_id, 20210200);
    const sb = (await sB2.call(dispatch2, 23499, { activity_id: 10000150 })).decoded;
    assert.equal(sb.list.length, 2);
  });

  await t.test("hub 实时推送全服限量礼包库存变更 & scheduler 每日重置推送", async () => {
    const hub = createSessionHub({ protocol, store, log });
    const scheduler = createScheduler({ log, ctx: { hub } });
    const dispatchH = createDispatcher({ protocol, store, config, hub, scheduler, log });
    await actCoreA.register(dispatchH, { protocol, store, config, hub, scheduler, log });
    assert.ok(scheduler.listJobs().includes("act-core-a:daily-reset"));

    const accC = store.getOrCreateAccount("u_act_c", { name: "C" });
    const pC = store.createPlayer(accC.uid, { name: "在线玩家丙", sex: 1 });
    pC.level = 20;
    ensureCore(pC, config);
    store.savePlayer(pC);
    const sC = makeSession(protocol, accC, pC);
    const sObserver = makeSession(protocol, accA, playerA);
    hub.attach(sC.session);
    hub.attach(sObserver.session);

    sObserver.sent.length = 0;
    const claimC = (await sC.call(dispatchH, 23437, { a2c3tivity_id: 10000070, i2d: 1 })).decoded;
    assert.equal(claimC.c2o3de, 1);
    const stockPush = sObserver.sent.find((m) => m.id === 23436);
    assert.ok(stockPush, "online observer should receive live 23436 stock push");
    assert.equal(stockPush.decoded.l2i3st.find((x) => x.g2i3ft_id === 1).n2o3w_num, 2);

    sObserver.sent.length = 0;
    await scheduler.runTick(Date.now() + 2 * 86400 * 1000);
    assert.ok(sObserver.sent.some((m) => m.id === 23401), "daily reset should push 23401");
    assert.ok(sObserver.sent.some((m) => m.id === 23462), "daily reset should push 23462");
  });
});
