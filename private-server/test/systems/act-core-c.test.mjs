// Activities Core Batch C (23650..23699 & 32300..32340, 43 protocol IDs) integration test.
// Uses real codec, real server_root configs, temp dataDir store, and real dispatcher.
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
import { ensureCore, addCurrency, addBagItem, bagCount, removeBagByBase, getCurrency } from "../../src/systems/core/state.js";
import { fillFields, todayKey } from "../../src/systems/ext-helpers.js";
import battleBoss from "../../src/systems/battle/boss.js";
import actCoreC from "../../src/systems/activities/act-core-c.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../../..");
const gameRoot = path.resolve(process.env.XK_ROOT || path.resolve(projectRoot, ".."));

const ALL_IDS = [
  23650, 23651, 23652, 23654, 23657,
  23662, 23664, 23665, 23666,
  23675, 23676,
  23680, 23681, 23682, 23683,
  23685, 23686, 23687, 23688,
  23691, 23692,
  23695, 23696,
  23697, 23698, 23699,
  32300, 32301,
  32305, 32306, 32307,
  32311, 32312,
  32325, 32326, 32327, 32328,
  32330,
  32335, 32336, 32337, 32338, 32340,
];

function int64ToNum(v) {
  if (typeof v === "number") return v;
  const [hi, lo] = String(v).split("~").map(Number);
  return hi * 4294967296 + lo;
}

function assertMatchesSchema(fields, obj, label) {
  assert.ok(obj && typeof obj === "object", `${label}: expected object`);
  for (const f of fields || []) {
    assert.ok(Object.prototype.hasOwnProperty.call(obj, f.name), `${label}: missing field ${f.name}`);
    const v = obj[f.name];
    if (f.type === "array") {
      assert.ok(Array.isArray(v), `${label}.${f.name}: expected array`);
      for (let i = 0; i < v.length; i++) {
        assertMatchesSchema(f.fields || [], v[i], `${label}.${f.name}[${i}]`);
      }
    } else if (f.type === "int64") {
      assert.equal(typeof v, "string", `${label}.${f.name}: expected int64 string`);
      assert.match(v, /^-?\d+~\d+$/, `${label}.${f.name}: invalid int64 format ${v}`);
    } else if (f.type === "string") {
      assert.equal(typeof v, "string", `${label}.${f.name}: expected string`);
    } else {
      assert.equal(typeof v, "number", `${label}.${f.name}: expected number`);
      assert.ok(Number.isInteger(v) && Number.isFinite(v), `${label}.${f.name}: expected finite int`);
    }
  }
}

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
      assertMatchesSchema(fields, decoded, `S2C:${rid}`);
      session.sent.push({ id: rid, decoded });
    },
  };
  return session;
}

test("systems/activities/act-core-c: 43 protocol IDs round-trip, state flows, integrations, and restart persistence", async (t) => {
  const protocol = loadProtocol(path.join(gameRoot, "_meta", "xkpro.decoded.json"));
  const config = await loadConfigs(gameRoot);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xkc-act-c-"));
  t.after(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch {} });

  const logs = [];
  const log = (m) => logs.push(String(m));
  const store = createStore({ dataDir, log });
  const dispatch = createDispatcher({ protocol, store, config, log });
  battleBoss.register(dispatch, { store, config, protocol, log });
  const registered = await actCoreC.register(dispatch, { store, config, protocol, log });

  const acc1 = store.getOrCreateAccount("u-actc-1", { channel: "local" });
  const p1 = store.createPlayer("u-actc-1", { name: "核心C玩家一", sex: 1 });
  const acc2 = store.getOrCreateAccount("u-actc-2", { channel: "local" });
  const p2 = store.createPlayer("u-actc-2", { name: "核心C玩家二", sex: 2 });

  const { core: c1 } = ensureCore(p1, config);
  const { core: c2 } = ensureCore(p2, config);
  p1.level = 50;
  p2.level = 30;
  addCurrency(c1, "g2o3ld", 50000);
  addCurrency(c2, "g2o3ld", 10000);
  c1.f2c = "12000";
  c2.f2c = "8000";
  c1.heroes = {
    nextId: 10,
    list: [
      { i2d: 1, b2a3se_id: 101010, l2e3vel: 60, f2c: 5000 },
      { i2d: 2, b2a3se_id: 102010, l2e3vel: 45, f2c: 3500 },
    ],
  };

  // Seed read-only guild data in __xk_social_system__.
  const socialAcc = store.getOrCreateAccount("__xk_social_system__", { system: "__xk_social_system__" });
  socialAcc.xkSocialDb = {
    guilds: {
      88: {
        id: 88,
        name: "像素联盟",
        flag: 3,
        leaderId: p1.id,
        members: [
          { id: p1.id, name: p1.name, lev: p1.level, post: 1 },
          { id: p2.id, name: p2.name, lev: p2.level, post: 0 },
        ],
      },
    },
    players: {},
  };
  store.saveAccount(socialAcc);
  p1.state.social = { guildId: 88, guildName: "像素联盟" };
  p2.state.social = { guildId: 88, guildName: "像素联盟" };
  store.savePlayer(p1);
  store.savePlayer(p2);

  const s1 = makeSession(protocol, acc1, p1);
  const s2 = makeSession(protocol, acc2, p2);

  async function call(sess, id, data = {}) {
    const reqFields = protocol.c1tos2.get(id);
    assert.ok(reqFields, `request id ${id} has no c1tos2 schema`);
    const normalizedReq = fillFields(reqFields, data || {});
    const decodedReq = decodeFields(reqFields, encodeFields(reqFields, normalizedReq));
    sess.sent.length = 0;
    await dispatch.handle(sess, id, decodedReq);
    const same = sess.sent.filter((x) => x.id === id);
    assert.ok(same.length > 0, `no reply received for id ${id}`);
    return same[same.length - 1].decoded;
  }

  await t.test("registration metadata covers all 43 IDs with accurate implemented/partial split", () => {
    assert.equal(registered, 43);
    let impl = 0;
    let partial = 0;
    for (const id of ALL_IDS) {
      const meta = dispatch.metas.get(id);
      assert.ok(meta, `missing meta for ${id}`);
      assert.equal(meta.path, "systems/activities/act-core-c.js");
      if (meta.status === "implemented") impl++;
      else if (meta.status === "partial") partial++;
      else assert.fail(`unexpected status ${meta.status} for ${id}`);
    }
    assert.equal(impl, 35);
    assert.equal(partial, 8);
  });

  await t.test("C->S and S->C codec round-trip sweep across all 43 IDs", async () => {
    const accSweep = store.getOrCreateAccount("u-actc-sweep", { channel: "local" });
    const pSweep = store.createPlayer("u-actc-sweep", { name: "协议扫描C", sex: 1 });
    const sSweep = makeSession(protocol, accSweep, pSweep);
    for (const id of ALL_IDS) {
      const res = await call(sSweep, id, {});
      assert.ok(res && typeof res === "object", `invalid reply for ${id}`);
    }
    assert.ok(!logs.some((m) => m.includes("handler error")), logs.join("\n"));
  });

  await t.test("23650..23657 linkage boss lineup dedupe, battle, rewards, rank, and day reset", async () => {
    const badAtk = await call(s1, 23651, { act_id: 0, boss_id: 505160 });
    assert.equal(badAtk.code, 0);
    const badClaim = await call(s1, 23652, { act_id: 0 });
    assert.equal(badClaim.code, 0);

    // Lineup supports instance ID (1) & base ID (102010), deduplicates duplicate hero spam.
    const lineup = await call(s1, 23657, {
      list: [
        { pos: 1, id: 1 },
        { pos: 2, id: 102010 },
        { pos: 3, id: 102010 },
        { pos: 1, id: 999999 },
      ],
    });
    assert.equal(int64ToNum(lineup.fc), 8500);
    assert.equal(lineup.lev, 60);

    const atk1 = await call(s1, 23651, { act_id: 10011250, boss_id: 505160 });
    assert.equal(atk1.code, 1);
    const p1Hurt = int64ToNum(atk1.hurt);
    assert.ok(p1Hurt >= 15000);
    const push23655 = s1.sent.find((m) => m.id === 23655);
    assert.ok(push23655, "23651 should push schema-valid 23655 replay packet");
    assert.equal(push23655.decoded.battle_type, 97);
    assert.equal(push23655.decoded.round_max, 15);
    assert.ok(push23655.decoded.objects.length === 2 && push23655.decoded.p_stat.length > 0);
    assert.equal(int64ToNum(push23655.decoded.hurt), p1Hurt);
    const replayId = String(int64ToNum(push23655.decoded.replay_id));
    assert.ok(p1.state.miscExt?.battle?.replays?.[replayId], "23651 replay should be persisted");
    const atk2Lb = await call(s2, 23651, { act_id: 10011250, boss_id: 505160 });
    const p2Hurt = int64ToNum(atk2Lb.hurt);

    const info = await call(s1, 23650, { act_id: 10011250 });
    assert.equal(info.boss_list[0].boss_id, 505160);
    assert.ok(info.wave > 1);
    assert.ok(info.reward.some((r) => r.state === 1));

    const claim1 = await call(s1, 23652, { act_id: 10011250 });
    assert.equal(claim1.code, 1);
    assert.ok(bagCount(c1, 20210640) > 0);
    const claimDup = await call(s1, 23652, { act_id: 10011250 });
    assert.equal(claimDup.code, 0);

    const rank = await call(s1, 23654, { act_id: 10011250 });
    assert.equal(rank.rank_list.length, 2);
    const expectedFirst = p1Hurt >= p2Hurt ? p1.name : p2.name;
    const expectedSecond = p1Hurt >= p2Hurt ? p2.name : p1.name;
    assert.equal(rank.rank_list[0].name, expectedFirst);
    assert.equal(rank.rank_list[1].name, expectedSecond);
    assert.equal(rank.pos, p1Hurt >= p2Hurt ? 1 : 2);
    assert.ok(int64ToNum(rank.rank_list[0].history_score) >= int64ToNum(rank.rank_list[1].history_score));
    p1.__expectedLbPos = rank.pos;

    // Day rollover resets todayAccHurt, wave, and claimedIds while preserving maxHistoryHurt.
    const savedMax = int64ToNum(info.max_history_hurt);
    p1.state.activities.coreC.lbBoss["10011250"].dayKey = "2000-01-01";
    const infoNext = await call(s1, 23650, { act_id: 10011250 });
    assert.equal(int64ToNum(infoNext.today_acc_hurt), 0);
    assert.equal(infoNext.wave, 1);
    assert.equal(int64ToNum(infoNext.max_history_hurt), savedMax);
  });

  await t.test("23661 (battle/boss) integrates with 23662/23664/23665/23666 nian boss claim and ranks", async () => {
    const noAct = await call(s1, 23662, { act_id: 0 });
    assert.equal(noAct.code, 0);
    const noHurt = await call(s1, 23662, { act_id: 10011260 });
    assert.equal(noHurt.code, 0);

    // Fight via battle/boss.js 23661 -> writes player.state.battle.boss.acts["10011260"].
    const atk1 = await call(s1, 23661, { act_id: 10011260, boss_id: 505160, aid_list: [] });
    assert.equal(atk1.code, 1);
    const atk2 = await call(s2, 23661, { act_id: 10011260, boss_id: 505160, aid_list: [] });
    assert.equal(atk2.code, 1);
    const nianHurt1 = int64ToNum(atk1.hurt);
    const nianHurt2 = int64ToNum(atk2.hurt);

    const gold0 = getCurrency(c1, "g2o3ld");
    const claim = await call(s1, 23662, { act_id: 10011260 });
    assert.equal(claim.code, 1);
    const expectedMinGold = (nianHurt1 >= 1000 ? 188 : 0) + (nianHurt1 >= 2000 ? 288 : 0);
    assert.ok(getCurrency(c1, "g2o3ld") >= gold0 + expectedMinGold);
    const claimDup = await call(s1, 23662, { act_id: 10011260 });
    assert.equal(claimDup.code, 0);

    const pRank = await call(s1, 23664, { act_id: 10011260 });
    assert.equal(pRank.pos, nianHurt1 >= nianHurt2 ? 1 : 2);
    assert.equal(int64ToNum(pRank.history_score), nianHurt1);
    assert.ok(int64ToNum(pRank.history_score) > 0);

    const gRank = await call(s2, 23665, { act_id: 10011260 });
    assert.equal(gRank.pos, 1);
    assert.equal(gRank.rank_list[0].name, "像素联盟");
    assert.equal(gRank.flag, 3);
    assert.ok(int64ToNum(gRank.score) >= int64ToNum(atk1.hurt) + int64ToNum(atk2.hurt));

    const mRank = await call(s1, 23666, { act_id: 10011260 });
    assert.equal(mRank.members.length, 2);
    assert.equal(mRank.pos, 1);
  });

  await t.test("23675/23676 festival sign day validation, idempotency, and milestone claim", async () => {
    const info0 = await call(s1, 23675, { activity_id: 10011270 });
    assert.equal(info0.cur_day, 1);
    assert.equal(info0.list.length, 10);
    assert.equal(info0.progress_list.length, 3);

    assert.equal((await call(s1, 23676, { activity_id: 10011270, sign: 9, day: 1 })).code, 0);
    assert.equal((await call(s1, 23676, { activity_id: 10011270, sign: 1, day: 11 })).code, 0);
    assert.equal((await call(s1, 23676, { activity_id: 10011270, sign: 1, day: 2 })).code, 0);
    assert.equal((await call(s1, 23676, { activity_id: 10011270, sign: 1, day: 1 })).code, 1);
    assert.equal((await call(s1, 23676, { activity_id: 10011270, sign: 1, day: 1 })).code, 0);

    // Advance startDayNum by 2 days to unlock day 2 & 3 makeup sign-ins -> milestone 1 (target 3).
    p1.state.activities.coreC.festSign["10011270"].startDayNum -= 2;
    assert.equal((await call(s1, 23676, { activity_id: 10011270, sign: 1, day: 2 })).code, 1);
    assert.equal((await call(s1, 23676, { activity_id: 10011270, sign: 1, day: 3 })).code, 1);
    const msOk = await call(s1, 23676, { activity_id: 10011270, sign: 2, day: 0 });
    assert.equal(msOk.code, 1);
    assert.equal((await call(s1, 23676, { activity_id: 10011270, sign: 2, day: 0 })).code, 0);
  });

  await t.test("23680..23683 wish recruit select, draw (ticket/gold/pity), gift limits, and daily reset", async () => {
    const info0 = await call(s1, 23680, { a2c3tivity_id: 10011290 });
    assert.ok(info0.h2e3ro_list.length > 0);
    assert.ok(info0.l2i3st.length > 0);

    // Invalid hero rejected; valid hero increments record ID.
    assert.equal((await call(s1, 23682, { a2c3tivity_id: 10011290, b2a3se_id: 99999999 })).c2o3de, 0);
    const sel = await call(s1, 23682, { a2c3tivity_id: 10011290, b2a3se_id: 102010 });
    assert.equal(sel.c2o3de, 1);
    assert.equal(int64ToNum(sel.r2e3ocrd_id), 2);

    // Gift 19001 is paid -> rejected; gift 19000 costs 300 gold, limit 1.
    assert.equal((await call(s1, 23683, { a2c3tivity_id: 10011290, g2i3ft_id: 19001 })).c2o3de, 0);
    assert.equal((await call(s1, 23683, { a2c3tivity_id: 10011290, g2i3ft_id: 32000 })).c2o3de, 0);
    const g0 = getCurrency(c1, "g2o3ld");
    const buyGift = await call(s1, 23683, { a2c3tivity_id: 10011290, g2i3ft_id: 19000 });
    assert.equal(buyGift.c2o3de, 1);
    assert.equal(buyGift.b2u3y_times, 1);
    assert.equal(getCurrency(c1, "g2o3ld"), g0 - 300);
    assert.equal((await call(s1, 23683, { a2c3tivity_id: 10011290, g2i3ft_id: 19000 })).c2o3de, 0);

    // Invalid draw count rejected.
    assert.equal((await call(s1, 23681, { a2c3tivity_id: 10011290, t2i3mes: 3 })).c2o3de, 0);

    // Draw 1x using the ticket granted by gift 19000.
    const tBefore = bagCount(c1, 20210610);
    const d1 = await call(s1, 23681, { a2c3tivity_id: 10011290, t2i3mes: 1 });
    assert.equal(d1.c2o3de, 1);
    assert.equal(d1.t2o3day_times, 1);
    assert.equal(d1.g2o3ld_times, 0);
    assert.equal(bagCount(c1, 20210610), tBefore - 1);

    // Set ensureTimes=1 and draw 1x using diamonds (no tickets left) -> triggers pity reward & reset to 50.
    const remTickets = bagCount(c1, 20210610);
    if (remTickets > 0) removeBagByBase(c1, 20210610, remTickets);
    p1.state.activities.coreC.wishRecruit["10011290"].ensureTimes = 1;
    const g1 = getCurrency(c1, "g2o3ld");
    const dPity = await call(s1, 23681, { a2c3tivity_id: 10011290, t2i3mes: 1 });
    assert.equal(dPity.c2o3de, 1);
    assert.equal(dPity.g2o3ld_times, 1);
    assert.equal(dPity.e2n3sure_times, 50);
    assert.equal(getCurrency(c1, "g2o3ld"), g1 - 300);
    assert.ok(bagCount(c1, 1505100) >= 50);

    // Diamond draw cap enforced without spending diamonds.
    p1.state.activities.coreC.wishRecruit["10011290"].goldTimes = 100;
    const gCap = getCurrency(c1, "g2o3ld");
    assert.equal((await call(s1, 23681, { a2c3tivity_id: 10011290, t2i3mes: 1 })).c2o3de, 0);
    assert.equal(getCurrency(c1, "g2o3ld"), gCap);

    // Daily reset clears todayTimes, goldTimes, and resetType=1 gift (19000), preserves ensureTimes/selectId.
    p1.state.activities.coreC.wishRecruit["10011290"].dayKey = "2000-01-01";
    const infoNext = await call(s1, 23680, { a2c3tivity_id: 10011290 });
    assert.equal(infoNext.t2o3day_times, 0);
    assert.equal(infoNext.g2o3ld_times, 0);
    assert.equal(infoNext.s2e3lect_id, 102010);
    assert.equal(infoNext.l2i3st.find((g) => g.g2i3ft_id === 19000).b2u3y_times, 0);
  });

  await t.test("23685..23688 linkage order recharge unlock, buy levels, batch claim, and weekly task cap", async () => {
    assert.equal((await call(s1, 23687, { activity_id: 10011300, buy_num: 0 })).code, 0);
    assert.equal((await call(s1, 23687, { activity_id: 10011300, buy_num: 101 })).code, 0);

    // Simulate purchasing battle pass charge_id 110000 in economy.
    p1.state.economy = { recharge: { purchased: { 110000: 1 } }, dailyCharge: { day: todayKey(), charged: 680 } };
    const info0 = await call(s1, 23685, { activity_id: 10011300 });
    assert.equal(info0.buy_statue, 1);
    assert.equal(info0.exp, info0.lev);

    const g0 = getCurrency(c1, "g2o3ld");
    const buy = await call(s1, 23687, { activity_id: 10011300, buy_num: 2 });
    assert.equal(buy.code, 1);
    assert.equal(getCurrency(c1, "g2o3ld"), g0 - 4000);

    const claim = await call(s1, 23686, { activity_id: 10011300, normal: [{ id: 1 }, { id: 1 }], charge: [{ id: 1 }] });
    assert.equal(claim.code, 1);
    assert.equal(claim.normal.length, 1);
    assert.equal(claim.charge.length, 1);
    assert.equal((await call(s1, 23686, { activity_id: 10011300, normal: [{ id: 1 }], charge: [{ id: 1 }] })).code, 0);

    // Task reward claim enforces weekly cap.
    const lSt = p1.state.activities.coreC.lOrder["10011300"];
    lSt.taskStatus = 1;
    assert.equal((await call(s1, 23688, { activity_id: 10011300, id: 1 })).code, 1);
    assert.equal((await call(s1, 23688, { activity_id: 10011300, id: 1 })).code, 0);
    lSt.taskStatus = 1;
    lSt.weekCount = 5;
    assert.equal((await call(s1, 23688, { activity_id: 10011300, id: 1 })).code, 0);

    // Week rollover resets weekCount.
    lSt.weekKey = "2000-01-03";
    const infoWeek = await call(s1, 23685, { activity_id: 10011300 });
    assert.equal(infoWeek.week_count, 0);
  });

  await t.test("23691/23692 red bag lottery & 23695..23699 calendar/share integration", async () => {
    // Calendar sign-in & idempotency.
    const cal0 = await call(s1, 23695, { act_id: 10041320 });
    assert.equal(cal0.sign, 0);
    const gCal = getCurrency(c1, "g2o3ld");
    assert.equal((await call(s1, 23696, { act_id: 10041320 })).code, 1);
    assert.equal(getCurrency(c1, "g2o3ld"), gCal + 66);
    assert.equal((await call(s1, 23696, { act_id: 10041320 })).code, 0);
    p1.state.activities.coreC.calendar["10041320"].dayKey = "2000-01-01";
    assert.equal((await call(s1, 23695, { act_id: 10041320 })).sign, 0);

    // Share daily limit advances share task 1 AND red bag task 1.
    assert.equal((await call(s1, 23699, { act_id: 10011310 })).code, 1);
    assert.equal((await call(s1, 23699, { act_id: 10011310 })).code, 0);
    const shInfo = await call(s1, 23697, { act_id: 10011310 });
    assert.equal(shInfo.task_list.find((x) => x.id === 1).status, 1);
    assert.equal((await call(s1, 23698, { activity_id: 10011310, id: 1 })).code, 1);
    assert.equal((await call(s1, 23698, { activity_id: 10011310, id: 1 })).code, 0);

    // Seed daily active=150 (task 2) and economy.dailyCharge=680 (task 3) -> all 3 red bag tasks claimable!
    c1.tasks.activity = { dayKey: todayKey(), progress: {}, claimed: {}, active: 150 };
    assert.equal((await call(s1, 23691, { activity_id: 10011310, id: 99 })).code, 0);
    assert.equal((await call(s1, 23691, { activity_id: 10011310, id: 1 })).code, 1);
    assert.equal((await call(s1, 23691, { activity_id: 10011310, id: 2 })).code, 1);
    assert.equal((await call(s1, 23691, { activity_id: 10011310, id: 3 })).code, 1);
    assert.equal((await call(s1, 23691, { activity_id: 10011310, id: 1 })).code, 0);
    assert.ok(bagCount(c1, 20211060) >= 3);

    // Draw consumes ticket & rewards valid diamond amount.
    const gDraw = getCurrency(c1, "g2o3ld");
    const draw = await call(s1, 23692, { activity_id: 10011310 });
    assert.equal(draw.code, 1);
    assert.ok([66, 88, 168, 288, 666, 1888, 8888].includes(draw.val));
    assert.equal(getCurrency(c1, "g2o3ld"), gDraw + draw.val);
  });

  await t.test("32300/32301 hero acc gift syncs economy.dailyCharge & day rollover counts completedDays", async () => {
    const info0 = await call(s1, 32300, { activity_id: 10011340 });
    const row1 = info0.list.find((r) => r.task_id === 1);
    assert.equal(row1.value, 680);
    assert.equal(row1.statue, 1);
    assert.equal((await call(s1, 32301, { activity_id: 10011340, id: 1 })).code, 1);
    assert.equal((await call(s1, 32301, { activity_id: 10011340, id: 1 })).code, 0);
    assert.equal(bagCount(c1, 20210400), 5);

    // Cumulative day 3 task not yet done (only 1 day counted).
    assert.equal((await call(s1, 32301, { activity_id: 10011340, id: 2 })).code, 0);

    // Simulate 2 more recharged days -> completedDays reaches 3.
    const ha = p1.state.activities.coreC.heroAcc["10011340"];
    ha.dayKey = "2026-01-01";
    ha.todayCharge = 680;
    ha.lastCountedDay = "";
    ha.completedDays = 1;
    p1.state.economy.dailyCharge = { day: todayKey(), charged: 680 };
    const info3 = await call(s1, 32300, { activity_id: 10011340 });
    assert.equal(info3.list.find((r) => r.task_id === 2).value, 3);
    assert.equal(info3.list.find((r) => r.task_id === 2).statue, 1);
    assert.equal((await call(s1, 32301, { activity_id: 10011340, id: 2 })).code, 1);
  });

  await t.test("32305..32307 multi-task token recharge unlock, buy exp, and grade claim", async () => {
    p1.state.economy.recharge.purchased["106301"] = 1;
    const buyBad = await call(s1, 32307, { activity_id: 10031350, buy_num: 0 });
    assert.equal(buyBad.code, 0);
    const g0 = getCurrency(c1, "g2o3ld");
    // 10031350 has c2o3st = 20 in yy_multi_task_token_cfg[4].
    const buy = await call(s1, 32307, { activity_id: 10031350, buy_num: 3 });
    assert.equal(buy.code, 1);
    assert.equal(getCurrency(c1, "g2o3ld"), g0 - 60);

    const info = await call(s1, 32305, { activity_id: 10031350 });
    assert.equal(info.lev, 4);
    assert.equal(info.stage, 4);
    assert.equal(info.grade_list.find((g) => g.grade === 1).buy_state, 1);
    assert.equal(info.grade_list.find((g) => g.grade === 2).buy_state, 0);

    const claim = await call(s1, 32306, {
      activity_id: 10031350,
      grade_rewards: [
        { grade: 0, gift_id: 1 },
        { grade: 1, gift_id: 1 },
        { grade: 2, gift_id: 1 }, // locked
      ],
    });
    assert.equal(claim.code, 1);
    assert.equal(claim.grade_rewards.length, 2);
    assert.equal((await call(s1, 32306, { activity_id: 10031350, grade_rewards: [{ grade: 0, gift_id: 1 }] })).code, 0);
  });

  await t.test("32311/32312 td limit tasks derive progress from towerdef.td and daily active", async () => {
    p1.state.towerdef = {
      td: {
        lev: 12,
        stages: { "1001": { award_ids: [1, 2, 3] }, "1002": { award_ids: [1, 2, 3] } },
        equips: { "1": { pos_level: 5 } },
        magics: { "1": { lv: 6 }, "2": { lv: 4 } },
      },
    };
    const info = await call(s1, 32311, { activity_id: 10011360 });
    assert.equal(info.task_list.find((x) => x.id === 101).status, 1); // login
    assert.equal(info.task_list.find((x) => x.id === 102).status, 1); // active 150 >= 100
    assert.equal(info.task_list.find((x) => x.id === 103).status, 1); // login no-reset
    assert.equal(info.task_list.find((x) => x.id === 201).status, 1); // lev 12 >= 5
    assert.equal(info.task_list.find((x) => x.id === 301).status, 1); // 6 boxes >= 6
    assert.equal(info.task_list.find((x) => x.id === 402).status, 1); // equip lv 5 >= 5
    assert.equal(info.task_list.find((x) => x.id === 501).status, 1); // magic master 10 >= 10

    assert.equal((await call(s1, 32312, { activity_id: 10011360, id: 101 })).code, 1);
    assert.equal((await call(s1, 32312, { activity_id: 10011360, id: 103 })).code, 1);
    assert.equal((await call(s1, 32312, { activity_id: 10011360, id: 101 })).code, 0);

    // Day rollover resets 101 (daily) but preserves 103 (不重置).
    p1.state.activities.coreC.tdTask["10011360"].dayKey = "2000-01-01";
    const infoNext = await call(s1, 32311, { activity_id: 10011360 });
    assert.equal(infoNext.task_list.find((x) => x.id === 101).status, 1);
    assert.equal(infoNext.task_list.find((x) => x.id === 103).status, 2);
  });

  await t.test("32325..32328 lucky cat charge tier unlock, first 300% spin, log, and gift counts", async () => {
    c1.chargeGold = 200; // crosses tier 1 (160) -> grants 1 spin
    p1.state.economy.recharge.purchased["264037"] = 1; // lucky cat gift 1
    const st0 = await call(s1, 32325, { activity_id: 10011500 });
    assert.equal(st0.num, 1);
    assert.equal(st0.charge_val, 200);

    // Cannot spin without 6 tickets (9999995).
    assert.equal((await call(s1, 32326, { activity_id: 10011500 })).code, 0);
    addBagItem(c1, 9999995, 10, config);
    const spin = await call(s1, 32326, { activity_id: 10011500 });
    assert.equal(spin.code, 1);
    assert.equal(spin.mut_id, 1);
    assert.equal(spin.num, 18); // 6 * 300%
    assert.equal(bagCount(c1, 9999995), 22); // 10 - 6 + 18

    // Re-querying status does not double-grant tier 1 spin, and spinning with 0 spins fails.
    const st1 = await call(s1, 32325, { activity_id: 10011500 });
    assert.equal(st1.num, 0);
    assert.equal(st1.lottery_times, 1);
    assert.equal((await call(s1, 32326, { activity_id: 10011500 })).code, 0);

    const logRes = await call(s1, 32327, { activity_id: 10011500 });
    assert.equal(logRes.log.length, 1);
    assert.equal(logRes.log[0].gain_num, 18);

    const giftRes = await call(s1, 32328, { activity_id: 10011500 });
    assert.equal(giftRes.list.find((g) => g.gift_id === 1).count, 1);
  });

  await t.test("32330 gh seven hero joins yy_seven_hero_cfg[2] with economy.recharge.purchased", async () => {
    p1.state.economy.recharge.purchased["264043"] = 1; // pack id 1 in 10011390
    const res = await call(s1, 32330, { activity_id: 10011390 });
    assert.deepEqual(res.ids.map((x) => x.id), [1]);
  });

  await t.test("32335..32340 treasure dice roll, select, special roll, tile effects, and wrap-around", async () => {
    const actId = 10011400;
    const roll = await call(s1, 32336, { activity_id: actId });
    assert.equal(roll.code, 1);
    assert.equal(roll.dice_list.length, 3);
    // Cannot re-roll while pending dice exist.
    assert.equal((await call(s1, 32336, { activity_id: actId })).code, 0);

    const sel = await call(s1, 32337, { activity_id: actId, id: roll.dice_list[0].id });
    assert.equal(sel.code, 1);
    // Pool is consumed -> second pick rejected.
    assert.equal((await call(s1, 32337, { activity_id: actId, id: roll.dice_list[1].id })).code, 0);

    // Special roll validation & insufficient dice_coin rejection preserve current pos.
    const curPos = sel.pos;
    const badNum = await call(s1, 32338, { activity_id: actId, num: 7 });
    assert.equal(badNum.code, 0);
    assert.equal(badNum.pos, curPos);
    assert.equal((await call(s1, 32338, { activity_id: actId, num: 1 })).code, 0);

    // Place at 10, special roll 1 -> tile 11 ("积分+100").
    p1.state.activities.coreC.dice[String(actId)].pos = 10;
    addCurrency(c1, "dice_coin", 3);
    const sp1 = await call(s1, 32338, { activity_id: actId, num: 1 });
    assert.equal(sp1.code, 1);
    assert.equal(sp1.pos, 11);

    // Place at 18, special roll 2 -> tile 20 ("前进3步") -> pos 23.
    p1.state.activities.coreC.dice[String(actId)].pos = 18;
    const sp2 = await call(s1, 32338, { activity_id: actId, num: 2 });
    assert.equal(sp2.pos, 23);

    // Place at 26, special roll 1 -> tile 27 ("后退3步") -> pos 24.
    p1.state.activities.coreC.dice[String(actId)].pos = 26;
    const spBack = await call(s1, 32338, { activity_id: actId, num: 1 });
    assert.equal(spBack.pos, 24);

    // Place at 30, special roll 3 -> wraps mod 32 to pos 1 and increments round.
    addCurrency(c1, "dice_coin", 1);
    p1.state.activities.coreC.dice[String(actId)].pos = 30;
    const sp3 = await call(s1, 32338, { activity_id: actId, num: 3 });
    assert.equal(sp3.pos, 1);

    const board = await call(s1, 32335, { activity_id: actId });
    assert.equal(board.round, 2);
    assert.equal(board.pos, 1);
    assert.ok(board.process >= 100);
    assert.ok(board.progress_list.some((m) => m.id === 1));

    const posSync = await call(s1, 32340, {});
    assert.equal(posSync.activity_id, actId);
    assert.equal(posSync.pos, 1);
  });

  await t.test("store restart preserves player state and global actCoreCDb rankings/logs", async () => {
    const store2 = createStore({ dataDir, log });
    const dispatch2 = createDispatcher({ protocol, store: store2, config, log });
    await actCoreC.register(dispatch2, { store: store2, config, protocol, log });

    const acc1b = store2.getAccount("u-actc-1");
    const p1b = store2.getPlayer(p1.id);
    const s1b = makeSession(protocol, acc1b, p1b);

    const lbRank = await call(s1b, 23654, { act_id: 10011250 });
    assert.equal(lbRank.pos, p1.__expectedLbPos);
    assert.ok(int64ToNum(lbRank.history_score) > 0);

    const nyRank = await call(s1b, 23664, { act_id: 10011260 });
    assert.equal(nyRank.pos, 1);

    const catLog = await call(s1b, 32327, { activity_id: 10011500 });
    assert.equal(catLog.log.length, 1);

    const posSync = await call(s1b, 32340, { activity_id: 10011400 });
    assert.equal(posSync.pos, 1);

    const seven = await call(s1b, 32330, { activity_id: 10011390 });
    assert.deepEqual(seven.ids.map((x) => x.id), [1]);
  });

  await t.test("scheduler daily/weekly reset pushes refreshed 23650/23685/23695/32300/32311", async () => {
    const hub = createSessionHub({ protocol, store, log });
    const scheduler = createScheduler({ log, ctx: { hub } });
    const dispatchH = createDispatcher({ protocol, store, config, hub, scheduler, log });
    await actCoreC.register(dispatchH, { store, config, protocol, hub, scheduler, log });
    assert.ok(scheduler.listJobs().includes("act-core-c:daily-reset"));
    hub.attach(s1);
    s1.sent.length = 0;
    await scheduler.runTick(Date.now() + 10 * 86400 * 1000);
    const pushedIds = new Set(s1.sent.map((m) => m.id));
    for (const id of [23650, 23685, 23695, 32300, 32311]) {
      assert.ok(pushedIds.has(id), `expected scheduler push ${id}, got ${[...pushedIds]}`);
    }
  });
});
