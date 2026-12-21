// Activities Core Batch B (23530..23644, 63 protocol IDs) integration test.
// Uses real codec (both c1tos2 and s1toc2), real server_root configs, temp dataDir store, and real dispatcher.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadProtocol, encodeFields, decodeFields } from "../../src/codec/index.js";
import { createStore } from "../../src/storage/index.js";
import { createDispatcher } from "../../src/systems/dispatch.js";
import { createSessionHub } from "../../src/ws/hub.js";
import { createScheduler } from "../../src/systems/scheduler.js";
import { loadConfigs } from "../../src/config/index.js";
import { ensureCore, addCurrency, addBagItem, bagCount, getCurrency } from "../../src/systems/core/state.js";
import actCoreB from "../../src/systems/activities/act-core-b.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../../..");
const gameRoot = path.resolve(process.env.XK_ROOT || path.resolve(projectRoot, ".."));

const ALL_IDS = [
  23530, 23533, 23534, 23536, 23538, 23539, 23540, 23541, 23542, 23543, 23544,
  23551, 23552, 23555, 23556, 23557, 23558, 23560, 23562, 23563, 23564, 23570,
  23571, 23575, 23576, 23577, 23578, 23579, 23580, 23581, 23582, 23583, 23584,
  23590, 23591, 23595, 23596, 23597, 23601, 23602, 23603, 23604, 23605, 23611,
  23612, 23613, 23614, 23621, 23622, 23623, 23624, 23625, 23631, 23632, 23633,
  23634, 23635, 23636, 23640, 23641, 23642, 23643, 23644,
];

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

function defaultReqFor(fields) {
  const obj = {};
  for (const f of fields || []) {
    if (f.type === "array") obj[f.name] = [];
    else if (f.type === "string") obj[f.name] = "";
    else if (f.type === "int64") obj[f.name] = "0~0";
    else obj[f.name] = 0;
  }
  return obj;
}

test("systems/activities/act-core-b: 63 protocol IDs round-trip, stateful mutations, and restart persistence", async (t) => {
  const protocol = loadProtocol(path.join(gameRoot, "_meta", "xkpro.decoded.json"));
  const config = await loadConfigs(gameRoot);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xkc-act-b-"));
  t.after(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {} });

  const logs = [];
  const log = (m) => logs.push(String(m));
  const store = createStore({ dataDir, log });
  const dispatch = createDispatcher({ protocol, store, config, log });
  const registered = await actCoreB.register(dispatch, { store, config, protocol, log });

  const acc1 = store.getOrCreateAccount("u-actb-1", { channel: "local" });
  const p1 = store.createPlayer("u-actb-1", { name: "活动测试一", sex: 1 });
  const acc2 = store.getOrCreateAccount("u-actb-2", { channel: "local" });
  const p2 = store.createPlayer("u-actb-2", { name: "活动测试二", sex: 2 });

  const { core: c1 } = ensureCore(p1, config);
  addCurrency(c1, "g2o3ld", 50000);
  c1.f2c = "10000";
  c1.serverId = 7;
  c1.profile.shows = [{ k2e3y: 1, v2a3l: "105010" }];
  if (!Array.isArray(c1.heroes?.list)) c1.heroes = { nextId: 100, list: [] };
  c1.heroes.list.unshift(
    { i2d: 501, b2a3se_id: 105010, s2t3age: 1, l2e3vel: 60, s2t3ar: 5, l2i3nk_id: 3, l2i3nk_weapon: 2 },
    { i2d: 502, b2a3se_id: 505010, s2t3age: 2, l2e3vel: 80, s2t3ar: 6, l2i3nk_id: 9, l2i3nk_weapon: 4 },
  );

  const { core: c2 } = ensureCore(p2, config);
  addCurrency(c2, "g2o3ld", 10000);
  c2.serverId = 8;

  // Seed read-only guild data in __xk_social_system__ to verify read-only integration.
  const socialAcc = store.getOrCreateAccount("__xk_social_system__", { system: "__xk_social_system__" });
  const socialSnapshot = {
    guilds: {
      77: {
        id: 77,
        name: "星辰公会",
        flag: 2,
        active: 888,
        leaderId: p1.id,
        members: [
          { id: p1.id, post: 1, enterTime: 1700000000, lastLogout: 1700001000, activeLev: 3, online: 1 },
          { id: p2.id, post: 3, enterTime: 1700000100, lastLogout: 1700000900, activeLev: 2, online: 0 },
        ],
      },
    },
    players: {},
  };
  socialAcc.xkSocialDb = structuredClone(socialSnapshot);
  store.saveAccount(socialAcc);
  p1.state.social = { guildId: 77, guildName: "星辰公会" };
  p2.state.social = { guildId: 77, guildName: "星辰公会" };
  store.savePlayer(p1);
  store.savePlayer(p2);

  const s1 = makeSession(protocol, acc1, p1);
  const s2 = makeSession(protocol, acc2, p2);

  async function call(sess, id, data = {}) {
    const reqFields = protocol.c1tos2.get(id);
    assert.ok(reqFields, `request id ${id} has no c1tos2 schema`);
    const reqObj = { ...defaultReqFor(reqFields), ...(data || {}) };
    const decodedReq = decodeFields(reqFields, encodeFields(reqFields, reqObj));
    sess.sent.length = 0;
    await dispatch.handle(sess, id, decodedReq);
    const same = sess.sent.filter((x) => x.id === id);
    assert.ok(same.length > 0, `no reply received for id ${id}`);
    return same[same.length - 1].decoded;
  }

  let savedHeroTrialStartSec = 0;

  await t.test("registration metadata matches all 63 IDs (34 implemented / 29 partial)", () => {
    assert.equal(registered, 63);
    let impl = 0;
    let partial = 0;
    for (const id of ALL_IDS) {
      const meta = dispatch.metas.get(id);
      assert.ok(meta, `missing meta for ${id}`);
      assert.equal(meta.path, "systems/activities/act-core-b.js");
      if (meta.status === "implemented") impl++;
      else if (meta.status === "partial") partial++;
      else assert.fail(`unexpected status ${meta.status} for ${id}`);
    }
    assert.equal(impl, 34);
    assert.equal(partial, 29);
  });

  await t.test("c2s + s2c round-trip encode/decode sweep across all 63 IDs", async () => {
    const accSweep = store.getOrCreateAccount("u-actb-sweep", { channel: "local" });
    const pSweep = store.createPlayer("u-actb-sweep", { name: "协议扫描", sex: 1 });
    const sSweep = makeSession(protocol, accSweep, pSweep);
    for (const id of ALL_IDS) {
      const res = await call(sSweep, id, {});
      assert.ok(res && typeof res === "object", `invalid reply for ${id}`);
    }
    assert.ok(!logs.some((m) => m.includes("handler error")), logs.join("\n"));
  });

  await t.test("23530 prosperity rank (frrank type=10) orders players, preserves max, and ranks beyond top 50", async () => {
    c1.currency.prosperity = 500;
    c2.currency.prosperity = 1200;
    const r1 = await call(s1, 23530, { activity_id: 10011010 });
    assert.equal(r1.type, 10);
    assert.equal(r1.player_val, 500);
    assert.ok(r1.list[0].show.some((x) => x.key === 1 && x.val === "105010"));

    // Drop prosperity and confirm historical max stays persisted.
    c1.currency.prosperity = 100;
    const r1b = await call(s1, 23530, { activity_id: 10011010 });
    assert.equal(r1b.player_val, 500);

    const r2 = await call(s2, 23530, { activity_id: 10011010 });
    assert.equal(r2.type, 10);
    assert.equal(r2.player_rank, 1);
    assert.equal(r2.list[0].name, "活动测试二");
    assert.equal(r2.list[1].name, "活动测试一");

    // Seed 55 higher entries to verify player_rank is computed across all rows, not just top 50.
    const sysAcc = store.getAccount("__xk_activities_b_system__");
    for (let i = 0; i < 55; i++) {
      const fakeId = 900000 + i;
      sysAcc.actCoreBDb.rechargeRanks["10011010"][String(fakeId)] = {
        id: fakeId, name: `NPC${i}`, lev: 10, show: [], officer: 0, val: 5000 + i, flag: 0,
      };
    }
    store.saveAccount(sysAcc);
    const r1Deep = await call(s1, 23530, { activity_id: 10011010 });
    assert.equal(r1Deep.list.length, 50);
    assert.equal(r1Deep.player_rank, 57);
  });

  await t.test("23533/23534 limited star-up detects real 5-star hero and enforces idempotency", async () => {
    const info = await call(s1, 23533, { activity_id: 10011020 });
    const t1 = info.task_list.find((x) => x.id === 1);
    assert.equal(t1.status, 1);
    const before = bagCount(c1, 20210100);
    const ok = await call(s1, 23534, { activity_id: 10011020, id: 1 });
    assert.equal(ok.code, 1);
    assert.equal(bagCount(c1, 20210100), before + 5);
    const dup = await call(s1, 23534, { activity_id: 10011020, id: 1 });
    assert.equal(dup.code, 0);
    const missing = await call(s1, 23534, { activity_id: 10011020, id: 9999 });
    assert.equal(missing.code, 0);
  });

  await t.test("23536 fantasy hero fashion gift reads economy.recharge.purchased and avoids leaking other acts", async () => {
    const empty = await call(s1, 23536, { activity_id: 10011050 });
    assert.equal(empty.gift_list.length, 0);

    p1.state.economy = { recharge: { purchased: { 135001: 1 } } };
    const hit = await call(s1, 23536, { activity_id: 10011050 });
    assert.deepEqual(hit.gift_list, [{ gift_id: 28001 }]);

    const unknown = await call(s1, 23536, { activity_id: 99999999 });
    assert.equal(unknown.gift_list.length, 0);
  });

  await t.test("23538..23544 god/demon trial battle, hero soul_lv, wave cfg, logs, rewards, ranks, and day reset", async () => {
    const info0 = await call(s1, 23538, { act_id: 10011060 });
    assert.equal(info0.soul_lv, 4); // derived from hero 505010 l2i3nk_weapon=4

    const atkNormal = await call(s1, 23539, { act_id: 10011060, boss_id: 505010, aid_list: [] });
    assert.equal(atkNormal.code, 1);
    const atkCapped = await call(s1, 23539, {
      act_id: 10011060,
      boss_id: 505010,
      aid_list: Array.from({ length: 50 }, (_, i) => ({ aid_hero_id: 1000 + i, aid_pos: i % 5 })),
    });
    assert.equal(atkCapped.code, 1);
    const hurtN = Number(atkNormal.hurt.split("~")[1]);
    const hurtC = Number(atkCapped.hurt.split("~")[1]);
    // 5-aid cap means hurt scales modestly over 0-aid base hurt (never linear in 50 aids).
    assert.ok(hurtC > hurtN, `expected 5-aid hurt > 0-aid hurt: normal=${hurtN}, capped=${hurtC}`);
    assert.ok(hurtC < hurtN * 2, `aid_list bonus not capped: normal=${hurtN}, capped=${hurtC}`);
    assert.ok(Object.keys(p1.state.miscExt?.battle?.replays || {}).length >= 2, "23539 should save simulateBattle replays");

    const info = await call(s1, 23538, { act_id: 10011060 });
    assert.ok(info.wave >= 2, `expected config wave >= 2, got ${info.wave}`);
    assert.ok(info.reward.some((r) => r.state === 1));

    const logsRes = await call(s1, 23541, { act_id: 10011060 });
    assert.equal(logsRes.log_list.length, 2);
    const snapHero = logsRes.log_list[0].list.find((h) => h.i2d === 501);
    assert.ok(snapHero, "expected seeded hero 501 in battle log snapshot");
    assert.equal(snapHero.l2i3nk_id, 3);
    assert.equal(snapHero.l2i3nk_weapon, 2);

    const claim = await call(s1, 23540, { act_id: 10011060 });
    assert.equal(claim.code, 1);
    const claimDup = await call(s1, 23540, { act_id: 10011060 });
    assert.equal(claimDup.code, 0);

    const pRank = await call(s1, 23542, { act_id: 10011060 });
    assert.equal(pRank.pos, 1);
    assert.equal(pRank.rank_list[0].server_id, 7);
    assert.ok(pRank.rank_list[0].show.some((x) => x.key === 1 && x.val === 105010));

    const gRank = await call(s1, 23543, { act_id: 10011060 });
    assert.equal(gRank.pos, 1);
    assert.equal(gRank.rank_list[0].name, "星辰公会");
    assert.equal(gRank.rank_list[0].flag, 2);

    const mRank = await call(s1, 23544, { act_id: 10011060 });
    assert.ok(mRank.members.length >= 2);
    assert.ok(mRank.members.find((m) => m.name === "活动测试一").show.length > 0);

    // Day rollover resets daily hurt/rewards while keeping max_history_hurt.
    const trialSt = p1.state.activities.coreB.trial["10011060"];
    const histBefore = trialSt.maxHistoryHurt;
    trialSt.day = "2000-01-01";
    const afterReset = await call(s1, 23538, { act_id: 10011060 });
    assert.equal(afterReset.today_acc_hurt, "0~0");
    assert.equal(Number(afterReset.max_history_hurt.split("~")[1]), histBefore);
  });

  await t.test("23551/23552 hero trial persists start_sec and enforces idempotent claim", async () => {
    const info0 = await call(s1, 23551, { activity_id: 115020 });
    assert.equal(info0.partner_id, 115020);
    savedHeroTrialStartSec = info0.start_sec;
    assert.ok(savedHeroTrialStartSec > 0);

    const gold0 = getCurrency(c1, "g2o3ld");
    const ok = await call(s1, 23552, { activity_id: 10011090 });
    assert.equal(ok.code, 1);
    assert.equal(getCurrency(c1, "g2o3ld"), gold0 + 200);
    const dup = await call(s1, 23552, { activity_id: 10011090 });
    assert.equal(dup.code, 0);
    const info = await call(s1, 23551, { activity_id: 10011090 });
    assert.equal(info.is_reward, 1);
  });

  await t.test("23555..23558 fantasy hero order daily task, buy exp, recharge unlock, and claim", async () => {
    const info0 = await call(s1, 23555, { activity_id: 10011070 });
    assert.equal(info0.task_list.find((x) => x.id === 1).status, 1);
    const tClaim = await call(s1, 23558, { activity_id: 10011070, id: 1 });
    assert.equal(tClaim.code, 1);
    const badBuy = await call(s1, 23557, { activity_id: 10011070, buy_num: 0 });
    assert.equal(badBuy.code, 0);
    const gold0 = getCurrency(c1, "g2o3ld");
    const buy = await call(s1, 23557, { activity_id: 10011070, buy_num: 7 });
    assert.equal(buy.code, 1);
    assert.equal(getCurrency(c1, "g2o3ld"), gold0 - 700);
    const info1 = await call(s1, 23555, { activity_id: 10011070 });
    assert.equal(info1.lev, 100);
    assert.equal(info1.list[0].free_statue, 1);
    assert.equal(info1.buy_statue, 0);

    // Unlock premium pass via real economy.recharge.purchased path.
    p1.state.economy.recharge.purchased["106101"] = 1;
    const rewardOk = await call(s1, 23556, { activity_id: 10011070, normal: [{ id: 1 }], charge: [{ id: 1 }] });
    assert.equal(rewardOk.code, 1);
    assert.equal(rewardOk.normal.length, 1);
    assert.equal(rewardOk.charge.length, 1);
    const rewardDup = await call(s1, 23556, { activity_id: 10011070, normal: [{ id: 1 }], charge: [{ id: 1 }] });
    assert.equal(rewardDup.code, 0);
  });

  await t.test("23560 seven-day hero gift returns all 42 gifts and reads economy.recharge.purchased", async () => {
    p1.state.economy.recharge.purchased["264043"] = 1;
    const res = await call(s1, 23560, { activity_id: 10011390 });
    assert.equal(res.list.length, 42);
    assert.equal(res.list[0].day, 1);
    assert.equal(res.list[0].top, 1);
    assert.equal(res.list[res.list.length - 1].day, 7);
    assert.deepEqual(res.gift_list, [{ id: 264043 }]);
  });

  await t.test("23562..23564 hero order buy exp, recharge unlock, and idempotent claim", async () => {
    const buy = await call(s1, 23564, { activity_id: 10011100, buy_num: 10 });
    assert.equal(buy.code, 1);
    p1.state.economy.recharge.purchased["106201"] = 1;
    const info = await call(s1, 23562, { activity_id: 10011100 });
    assert.equal(info.buy_statue, 1);
    assert.equal(info.list[0].free_statue, 1);
    assert.equal(info.list[0].statue, 1);
    const claim = await call(s1, 23563, { activity_id: 10011100, normal: [{ id: 1 }], charge: [{ id: 1 }] });
    assert.equal(claim.code, 1);
    assert.equal(claim.charge.length, 1);
    const dup = await call(s1, 23563, { activity_id: 10011100, normal: [{ id: 1 }], charge: [{ id: 1 }] });
    assert.equal(dup.code, 0);
  });

  await t.test("23570/23571 guild active rank reads read-only social DB without mutation", async () => {
    const gr = await call(s1, 23570, { activity_id: 10011110 });
    assert.equal(gr.pos, 1);
    assert.equal(gr.score, 888);
    assert.ok(gr.rank_list[0].show.some((x) => x.key === 1 && x.val === "105010"));
    const mem = await call(s1, 23571, { activity_id: 10011110 });
    assert.equal(mem.members.length, 2);
    assert.equal(mem.members.find((m) => m.name === "活动测试一").active_lev, 3);
    assert.equal(mem.members.find((m) => m.name === "活动测试二").status, 0);
    // Verify social DB was never mutated.
    assert.deepEqual(store.getAccount("__xk_social_system__").xkSocialDb, socialSnapshot);
  });

  await t.test("23575/23576 target sign-in day lock, rollover unlock & idempotency", async () => {
    const ok = await call(s1, 23576, { activity_id: 10011120, day: 1 });
    assert.equal(ok.code, 1);
    const locked = await call(s1, 23576, { activity_id: 10011120, day: 2 });
    assert.equal(locked.code, 0);
    const dup = await call(s1, 23576, { activity_id: 10011120, day: 1 });
    assert.equal(dup.code, 0);

    // Simulate next day via firstDay shift.
    p1.state.activities.coreB.targetSign["10011120"].firstDay -= 1;
    const day2Ok = await call(s1, 23576, { activity_id: 10011120, day: 2 });
    assert.equal(day2Ok.code, 1);
  });

  await t.test("23577..23580 aim reach wave advance & target task daily reset", async () => {
    await call(s1, 23577, { activity_id: 10011130 });
    const tc = p1.state.activities.coreB.targetConsume["10011130"];
    const reachCfg = config.get("yy_aim_reach_cfg")[2];
    const wave1 = Object.values(reachCfg).filter((r) => r.a2c3t_id === 10011130 && r.w2a3ve === 1);
    for (const r of wave1) tc.progress[String(r.t2a3sk_id)] = r.v2a3l;
    let lastWave = 1;
    for (const r of wave1) {
      const c = await call(s1, 23578, { activity_id: 10011130, id: r.t2a3sk_id });
      assert.equal(c.code, 1);
      lastWave = c.wave;
    }
    assert.equal(lastWave, 2);

    await call(s1, 23579, { activity_id: 10011140 });
    const tt = p1.state.activities.coreB.targetTask["10011140"];
    tt.dailyProgress["1"] = 1;
    const tOk = await call(s1, 23580, { activity_id: 10011140, id: 1 });
    assert.equal(tOk.code, 1);
    tt.day = "2000-01-01";
    const tReset = await call(s1, 23579, { activity_id: 10011140 });
    assert.equal(tReset.task_list.find((x) => x.id === 1).status, 0);
  });

  await t.test("23581/23582 limited exchange enforces cost, limit, open_day condition, and overflow", async () => {
    addBagItem(c1, 1505010, 5, config);
    const ok = await call(s1, 23582, { activity_id: 10051150, id: 1, times: 2 });
    assert.equal(ok.code, 1);
    assert.equal(bagCount(c1, 1505010), 3);
    assert.equal(bagCount(c1, 1505050), 2);
    const tooMany = await call(s1, 23582, { activity_id: 10051150, id: 1, times: 50 });
    assert.equal(tooMany.code, 0);
    const overflow = await call(s1, 23582, { activity_id: 10051150, id: 1, times: 2147483647 });
    assert.equal(overflow.code, 0);
    // 10061150 row 106 requires open_day >= 50.
    const gated = await call(s1, 23582, { activity_id: 10061150, id: 106, times: 1 });
    assert.equal(gated.code, 0);
    const info = await call(s1, 23581, { activity_id: 10051150 });
    assert.equal(info.exchange_list.find((x) => x.id === 1).times, 2);
  });

  await t.test("23583/23584 limit gift filters type=6, syncs recharge count, and enforces free limit", async () => {
    p1.state.economy.recharge.purchased["101001"] = 1;
    const info = await call(s1, 23583, { activity_id: 10011160 });
    assert.ok(!info.list.some((g) => g.gift_id === 14001), "type 14 gift should not mix into type 6 list");
    const paid = info.list.find((g) => g.charge_id === 101001);
    assert.equal(paid.count, 1);
    const rejectPaid = await call(s1, 23584, { activity_id: 10011160, gift_id: paid.gift_id });
    assert.equal(rejectPaid.code, 0);

    const freeGift = info.list.find((g) => g.charge_id === 0);
    assert.ok(freeGift && freeGift.gift_id >= 1000, `expected real gift_id, got ${JSON.stringify(freeGift)}`);
    const ok = await call(s1, 23584, { activity_id: 10011160, gift_id: freeGift.gift_id });
    assert.equal(ok.code, 1);
    const dup = await call(s1, 23584, { activity_id: 10011160, gift_id: freeGift.gift_id });
    assert.equal(dup.code, 0);
  });

  await t.test("23590/23591 & 23595..23597 multi-grade battle passes read configs & recharge state", async () => {
    p1.state.economy.recharge.purchased["106401"] = 1;
    const m0 = await call(s1, 23590, { activity_id: 10011350 });
    assert.equal(m0.grade_list.find((g) => g.grade === 1).buy_state, 1);
    p1.state.activities.coreB.multiTaskOrder["10011350"].lev = 10;
    const c0 = await call(s1, 23591, {
      activity_id: 10011350,
      grade_rewards: [{ grade: 0, gift_id: 1 }, { grade: 1, gift_id: 1 }, { grade: 2, gift_id: 1 }],
    });
    assert.equal(c0.code, 1);
    assert.equal(c0.grade_rewards.length, 2);

    p1.state.economy.recharge.purchased["106301"] = 1;
    const badBuy = await call(s1, 23597, { activity_id: 10011180, buy_num: -1 });
    assert.equal(badBuy.code, 0);
    const gold0 = getCurrency(c1, "g2o3ld");
    const buy = await call(s1, 23597, { activity_id: 10011180, buy_num: 1 });
    assert.equal(buy.code, 1);
    assert.equal(getCurrency(c1, "g2o3ld"), gold0 - 100);
    const c1Ok = await call(s1, 23596, {
      activity_id: 10011180,
      grade_rewards: [{ grade: 0, gift_id: 1 }, { grade: 1, gift_id: 1 }],
    });
    assert.equal(c1Ok.code, 1);
    assert.equal(c1Ok.grade_rewards.length, 2);
  });

  await t.test("23601..23605 without-turn finite lottery, 0-cost loss routing, and short-pool guard", async () => {
    const gifts = await call(s1, 23604, { activity_id: 10011190 });
    const freePack = gifts.list.find((g) => g.gift_id === 1);
    assert.equal(freePack.loss.length, 1);
    assert.equal(freePack.loss[0].num, 0);

    const opt = await call(s1, 23602, { activity_id: 10011190, id: 1, optional: 2 });
    assert.equal(opt.code, 1);
    const drawFree = await call(s1, 23603, { activity_id: 10011190, type: 1, cost_type: 1 });
    assert.equal(drawFree.code, 1);
    assert.equal(drawFree.use_num, 1);
    const giftRes = await call(s1, 23605, { activity_id: 10011190, gift_id: 1 });
    assert.equal(giftRes.code, 1);
    assert.ok(bagCount(c1, 20210800) >= 1);
    const drawPaid = await call(s1, 23603, { activity_id: 10011190, type: 1, cost_type: 1 });
    assert.equal(drawPaid.code, 1);
    assert.equal(drawPaid.use_num, 2);

    // Exhaust pool down to 3 items and ensure 10-pull refuses without charging.
    const wt = p1.state.activities.coreB.withoutTurn["10011190"];
    wt.poolCounts = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 3 };
    addBagItem(c1, 20210800, 10, config);
    const beforeTickets = bagCount(c1, 20210800);
    const shortTen = await call(s1, 23603, { activity_id: 10011190, type: 10, cost_type: 1 });
    assert.equal(shortTen.code, 0);
    assert.equal(bagCount(c1, 20210800), beforeTickets);
  });

  await t.test("23611..23614 pyramid lottery free first draw + ladder cost + gift loss routing", async () => {
    const gifts = await call(s1, 23613, { activity_id: 10021200 });
    assert.equal(gifts.list.find((g) => g.gift_id === 1).loss.length, 1);
    const d1 = await call(s1, 23612, { activity_id: 10021200 });
    assert.equal(d1.code, 1);
    const noCost = await call(s1, 23612, { activity_id: 10021200 });
    assert.equal(noCost.code, 0);
    const gOk = await call(s1, 23614, { activity_id: 10021200, gift_id: 1 });
    assert.equal(gOk.code, 1);
    const d2 = await call(s1, 23612, { activity_id: 10021200 });
    assert.equal(d2.code, 1);
  });

  await t.test("23621..23625 repeat lottery pity guarantee resets luck & enforces daily cap", async () => {
    const gifts = await call(s1, 23624, { activity_id: 10011210 });
    assert.equal(gifts.list.find((g) => g.gift_id === 1).loss.length, 1);
    const opt = await call(s1, 23622, { activity_id: 10011210, id: 1, optional: 2 });
    assert.equal(opt.code, 1);
    const st = p1.state.activities.coreB.repeatLottery["10011210"];
    st.luck = 49;
    st.useNum = 0;
    const draw = await call(s1, 23623, { activity_id: 10011210, type: 1, cost_type: 1 });
    assert.equal(draw.code, 1);
    assert.equal(draw.localtions[0].localtion, 1);
    const after = await call(s1, 23621, { activity_id: 10011210 });
    assert.equal(after.luck, 0);

    st.useNum = 9999;
    const capped = await call(s1, 23623, { activity_id: 10011210, type: 1, cost_type: 1 });
    assert.equal(capped.code, 0);
  });

  await t.test("23631..23636 star-turn schedule milestone claim & optional fallback", async () => {
    const gifts = await call(s1, 23634, { activity_id: 10011220 });
    assert.equal(gifts.list.find((g) => g.gift_id === 1).loss.length, 1);
    addBagItem(c1, 20211030, 10, config);
    const draw10 = await call(s1, 23633, { activity_id: 10011220, type: 10, cost_type: 1 });
    assert.equal(draw10.code, 1);
    assert.equal(draw10.total_num, 10);
    const info = await call(s1, 23631, { activity_id: 10011220 });
    assert.equal(info.schedule.find((x) => x.num === 10).status, 2);
    const claim = await call(s1, 23636, { activity_id: 10011220 });
    assert.equal(claim.code, 1);
    assert.equal(claim.schedule.find((x) => x.num === 10).status, 3);
    const dup = await call(s1, 23636, { activity_id: 10011220 });
    assert.equal(dup.code, 0);

    // Exhaust selected optional 1 and verify fallback to optional 2 on forced pity draw.
    const st = p1.state.activities.coreB.starTurn["10011220"];
    st.luck = 49;
    st.useNum = 0;
    st.optCounts["1:1"] = 0;
    st.optCounts["1:2"] = 2;
    st.optionals[1] = 1;
    const pity = await call(s1, 23633, { activity_id: 10011220, type: 1, cost_type: 1 });
    assert.equal(pity.code, 1);
    assert.equal(st.optCounts["1:2"], 1);
  });

  await t.test("23640/23641 small purchase uses client type semantics (2=free, 1=paid) and syncs recharge", async () => {
    p1.state.economy.recharge.purchased["264102"] = 1;
    const info = await call(s1, 23640, { activity_id: 10011230 });
    const free = info.list.find((g) => g.charge_id === 0);
    const paid = info.list.find((g) => g.charge_id === 264102);
    assert.ok(free);
    assert.equal(free.type, 2);
    assert.equal(paid.type, 1);
    assert.equal(paid.status, 2);

    const rejectPaid = await call(s1, 23641, { activity_id: 10011230, gift_id: paid.gift_id });
    assert.equal(rejectPaid.code, 0);
    const ok = await call(s1, 23641, { activity_id: 10011230, gift_id: free.gift_id });
    assert.equal(ok.code, 1);
    const dup = await call(s1, 23641, { activity_id: 10011230, gift_id: free.gift_id });
    assert.equal(dup.code, 0);
  });

  await t.test("23642..23644 badge activity parses real desc targets, tracks chargeGold, and claims milestones", async () => {
    c1.chargeGold = 1200;
    const info0 = await call(s1, 23642, { activity_id: 10011240 });
    assert.equal(info0.task_list.find((x) => x.id === 1).target_value, 250);
    const chargeTask = info0.task_list.find((x) => x.id === 9);
    assert.equal(chargeTask.target_value, 1000);
    assert.equal(chargeTask.status, 1);

    const buy = await call(s1, 23644, { activity_id: 10011240, buy_num: 3 });
    assert.equal(buy.code, 1);
    const over = await call(s1, 23644, { activity_id: 10011240, buy_num: 2 });
    assert.equal(over.code, 0);

    const info = await call(s1, 23642, { activity_id: 10011240 });
    assert.equal(info.progress, 3);
    assert.equal(info.progress_list.find((p) => p.target_value === 3).status, 1);

    // Specific milestone claim (sign=2, id=1) + duplicate check.
    const claim = await call(s1, 23643, { activity_id: 10011240, sign: 2, id: 1 });
    assert.equal(claim.code, 1);
    assert.equal(claim.id, 1);
    const dup = await call(s1, 23643, { activity_id: 10011240, sign: 2, id: 1 });
    assert.equal(dup.code, 0);

    // Claim recharge task (sign=1, id=9) advances progress to 4.
    const taskClaim = await call(s1, 23643, { activity_id: 10011240, sign: 1, id: 9 });
    assert.equal(taskClaim.code, 1);
    assert.equal((await call(s1, 23642, { activity_id: 10011240 })).progress, 4);
  });

  await t.test("disk restart persistence reloads player and global DB state", async () => {
    const store2 = createStore({ dataDir, log });
    const dispatch2 = createDispatcher({ protocol, store: store2, config, log });
    await actCoreB.register(dispatch2, { store: store2, config, protocol, log });
    const accReload = store2.getAccount("u-actb-1");
    const pReload = store2.getPlayer(p1.id);
    const sReload = makeSession(protocol, accReload, pReload);

    await dispatch2.handle(sReload, 23581, { activity_id: 10051150 });
    const ex = sReload.sent[0].decoded;
    assert.equal(ex.exchange_list.find((x) => x.id === 1).times, 2);

    sReload.sent.length = 0;
    await dispatch2.handle(sReload, 23542, { act_id: 10011060 });
    const rank = sReload.sent[0].decoded;
    assert.equal(rank.pos, 1);
    assert.ok(rank.rank_list.length >= 1);

    sReload.sent.length = 0;
    await dispatch2.handle(sReload, 23530, { activity_id: 10011010 });
    const prosp = sReload.sent[0].decoded;
    assert.equal(prosp.type, 10);
    assert.equal(prosp.player_val, 500);
    assert.equal(prosp.player_rank, 57);

    sReload.sent.length = 0;
    await dispatch2.handle(sReload, 23551, { activity_id: 115020 });
    assert.equal(sReload.sent[0].decoded.start_sec, savedHeroTrialStartSec);

    sReload.sent.length = 0;
    await dispatch2.handle(sReload, 23631, { activity_id: 10011220 });
    const st = sReload.sent[0].decoded;
    assert.equal(st.total_num, 11);
    assert.equal(st.schedule.find((x) => x.num === 10).status, 3);

    sReload.sent.length = 0;
    await dispatch2.handle(sReload, 23642, { activity_id: 10011240 });
    assert.equal(sReload.sent[0].decoded.progress, 4);
    assert.ok(!logs.some((m) => m.includes("handler error")), logs.join("\n"));
  });

  await t.test("scheduler daily-reset pushes refreshed 23538/23575/23579/23583 to online players", async () => {
    const hub = createSessionHub({ protocol, store, log });
    const scheduler = createScheduler({ log, ctx: { hub } });
    const dispatchH = createDispatcher({ protocol, store, config, hub, scheduler, log });
    await actCoreB.register(dispatchH, { store, config, protocol, hub, scheduler, log });
    assert.ok(scheduler.listJobs().includes("act-core-b:daily-reset"));
    hub.attach(s1);
    s1.sent.length = 0;
    await scheduler.runTick(Date.now() + 2 * 86400 * 1000);
    const pushedIds = new Set(s1.sent.map((m) => m.id));
    for (const id of [23538, 23575, 23579, 23583]) {
      assert.ok(pushedIds.has(id), `expected daily-reset push ${id}, got ${[...pushedIds]}`);
    }
  });
});
