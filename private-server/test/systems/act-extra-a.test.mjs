// Activities Extra Batch A tests (55 protocol IDs:
//   yytxctrl 22 + onlineawardctrl 2 + ghctrl 11 + zbookctrl 10 + pmactctrl 10).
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
import actExtraA from "../../src/systems/activities/act-extra-a.js";
import { toNum, todayKey } from "../../src/systems/ext-helpers.js";
import {
  ensureCore,
  addCurrency,
  getCurrency,
  addBagItem,
  bagCount,
} from "../../src/systems/core/state.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(__dirname, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");

const EXPECTED_IDS = [
  // yytxctrl.ts (22)
  18200, 18201, 18202, 18203, 18204, 18205, 18206, 18207,
  18209, 18210, 18211, 18212, 18213, 18215, 18216, 18217,
  18218, 18219, 18220, 18221, 18222, 18223,
  // onlineawardctrl.ts (2)
  22200, 22201,
  // ghctrl.ts (11)
  22250, 22251, 22252, 22253, 22254, 22255, 22256,
  32316, 32317, 32318, 32319,
  // zbookctrl.ts (10)
  23700, 23701, 23702, 23703, 23704, 23705, 23706, 23707, 23708, 23709,
  // pmactctrl.ts (10)
  23807, 23808, 23811, 23812, 23815, 23816, 23817, 23820, 23821, 23822,
];

const PARTIAL_IDS = new Set([18215, 18216, 23815, 23816, 23817, 32318]);

function makeSampleCs(fields) {
  const out = {};
  for (const f of fields || []) {
    if (f.type === "array") out[f.name] = [];
    else if (f.type === "string") out[f.name] = "test";
    else if (f.type === "int64") out[f.name] = "0~0";
    else out[f.name] = 0;
  }
  return out;
}

function makeHarness(dataDir, protocol, config) {
  const logs = [];
  const log = (m) => logs.push(String(m));
  const store = createStore({ dataDir, log });
  const hub = createSessionHub({ protocol, store, log });
  const scheduler = createScheduler({ log, ctx: { store, config, protocol, hub } });
  const dispatch = createDispatcher({ protocol, store, config, hub, scheduler, log });
  return { logs, log, store, hub, scheduler, dispatch };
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

test("systems/activities/act-extra-a: 55 protocols registration, round-trip, stateful flows, persistence", async (t) => {
  const protocol = loadProtocol(PROTO_PATH);
  const config = await loadConfigs(PROJECT_ROOT);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-act-extra-a-"));
  t.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  const { log, store, hub, scheduler, dispatch } = makeHarness(dataDir, protocol, config);
  const count = await actExtraA.register(dispatch, { protocol, store, config, hub, scheduler, log });

  await t.test("registration count, path, and honest status distribution", () => {
    assert.equal(count, 55);
    assert.equal(dispatch.handlers.size, 55);
    let impl = 0;
    let partial = 0;
    for (const id of EXPECTED_IDS) {
      assert.ok(dispatch.handlers.has(id), `missing handler ${id}`);
      const meta = dispatch.metas.get(id);
      assert.equal(meta.path, "systems/activities/act-extra-a.js", `wrong path for ${id}`);
      if (PARTIAL_IDS.has(id)) {
        assert.equal(meta.status, "partial", `expected partial for ${id}`);
        partial++;
      } else {
        assert.equal(meta.status, "implemented", `expected implemented for ${id}`);
        impl++;
      }
    }
    assert.equal(impl, 49);
    assert.equal(partial, 6);
    assert.ok(scheduler.listJobs().includes("act-extra-a:yytx-daily-reset"));
  });

  await t.test("full 55-ID C->S and S->C codec round-trip with zero handler errors", async () => {
    const acc = store.getOrCreateAccount("extra-a-rt", { channel: "local" });
    const player = store.createPlayer("extra-a-rt", { name: "RT测试A", sex: 1 });
    const rt = makeSession(protocol, acc, player);
    for (const id of EXPECTED_IDS) {
      const sample = makeSampleCs(protocol.c1tos2.get(id));
      const { decoded } = await rt.call(dispatch, id, sample);
      assert.equal(typeof decoded, "object", `id ${id} decoded must be object`);
    }
    for (const [id, st] of dispatch.stats) {
      assert.equal(st.errors, 0, `handler ${id} had ${st.errors} errors`);
    }
  });

  const mainAcc = store.getOrCreateAccount("extra-a-main", { channel: "local" });
  const mainPlayer = store.createPlayer("extra-a-main", { name: "主测玩家A", sex: 1 });
  const now = Date.now();
  mainPlayer.openTime = Math.floor(now / 1000);
  mainPlayer.level = 50;
  mainPlayer.state.social = { guildId: 77, guildName: "测试联盟" };
  const { core } = ensureCore(mainPlayer, config);
  core.f2c = 120000;
  addCurrency(core, "g2o3ld", 5000);
  store.savePlayer(mainPlayer);
  const s1 = makeSession(protocol, mainAcc, mainPlayer);

  await t.test("onlineawardctrl (22200, 22201): tick, claim, idempotency, daily rollover", async () => {
    const o0 = (await s1.call(dispatch, 22200)).decoded;
    assert.equal(o0.d2a3y, 1);
    assert.equal(o0.s2e3c, 0);
    assert.equal(o0.r2e3ward.length, 0);

    // Nothing eligible yet
    assert.equal((await s1.call(dispatch, 22201)).decoded.r2e3s, 0);

    // Simulate elapsed time in ticks (handler caps single jump delta to 120s to stop offline farming)
    mainPlayer.state.activities.extraA.online.lastTickMs = Date.now() - 15 * 60 * 1000;
    let o1;
    for (let i = 0; i < 13; i++) {
      mainPlayer.state.activities.extraA.online.lastTickMs = Date.now() - 120 * 1000;
      o1 = (await s1.call(dispatch, 22200)).decoded;
    }
    assert.ok(o1.s2e3c >= 1500);

    const beforeTicket = bagCount(core, 20210100);
    const c1 = (await s1.call(dispatch, 22201)).decoded;
    assert.equal(c1.r2e3s, 1);
    assert.deepEqual(c1.r2e3ward.map((r) => r.i2d), [101, 102]);
    assert.equal(bagCount(core, 20210100), beforeTicket + 10);

    // Idempotent duplicate claim
    assert.equal((await s1.call(dispatch, 22201)).decoded.r2e3s, 0);

    // Daily rollover increments loginDays and resets onlineSec while keeping claimed IDs
    mainPlayer.state.activities.extraA.online.dayKey = "2020-01-01";
    const o2 = (await s1.call(dispatch, 22200)).decoded;
    assert.equal(o2.d2a3y, 2);
    assert.equal(o2.s2e3c, 0);
    assert.deepEqual(o2.r2e3ward.map((r) => r.i2d), [101, 102]);
  });

  await t.test("ghctrl (22250-22256, 32316-32319): free gifts, coupon, recharge sync, tab4 chain", async () => {
    assert.equal((await s1.call(dispatch, 22256)).decoded.status, 1);

    // Tab 3 unactivated rejects with id=0 (client pushes t.id unconditionally!)
    const t3Err = (await s1.call(dispatch, 22251, { id: 2 })).decoded;
    assert.equal(t3Err.res, 0);
    assert.equal(t3Err.id, 0);
    assert.equal((await s1.call(dispatch, 22250)).decoded.sec, 0);

    // Simulate paid chargeId 264001 in economy.recharge.purchased
    mainPlayer.state.economy = { recharge: { purchased: { "264001": 1 }, orders: [] } };
    const goldBefore264001 = getCurrency(core, "g2o3ld");
    const t3On = (await s1.call(dispatch, 22250)).decoded;
    assert.ok(t3On.sec > 0);
    assert.deepEqual(t3On.reward.map((r) => r.id), [264001]);
    assert.equal(getCurrency(core, "g2o3ld"), goldBefore264001 + 60);
    // Day 2 not unlocked yet
    assert.equal((await s1.call(dispatch, 22251, { id: 2 })).decoded.res, 0);
    // Repeat query does not double-grant
    await s1.call(dispatch, 22250);
    assert.equal(getCurrency(core, "g2o3ld"), goldBefore264001 + 60);
    // Move activation back 1 day -> day 2 unlocks
    mainPlayer.state.activities.extraA.gh.tab3.sec -= 86400;
    const t3Claim2 = (await s1.call(dispatch, 22251, { id: 2 })).decoded;
    assert.equal(t3Claim2.res, 1);
    assert.equal(t3Claim2.id, 2);
    assert.equal((await s1.call(dispatch, 22251, { id: 2 })).decoded.res, 0);

    // Tab 1 daily free gift (id=1 for openDay 1..20)
    const coinBefore = getCurrency(core, "c2o3in");
    assert.equal((await s1.call(dispatch, 22253, { id: 1 })).decoded.res, 1);
    assert.equal(getCurrency(core, "c2o3in"), coinBefore + 5000);
    assert.equal((await s1.call(dispatch, 22253, { id: 1 })).decoded.res, 0); // duplicate
    assert.equal((await s1.call(dispatch, 22253, { id: 2 })).decoded.res, 0); // paid tier
    assert.equal((await s1.call(dispatch, 22253, { id: 6 })).decoded.res, 0); // openDay 21..9999

    // Tab 1 bundle purchase sync (264005)
    mainPlayer.state.economy.recharge.purchased["264005"] = 1;
    const t1Bundle = (await s1.call(dispatch, 22252)).decoded;
    assert.equal(t1Bundle.status, 1);
    assert.ok(t1Bundle.reward.some((r) => r.id === 5));
    assert.ok(t1Bundle.reward.some((r) => r.id === 2));

    // Daily rollover resets tab1 claimed & status without re-granting old 264005
    const couponBeforeRollover = bagCount(core, 9999995);
    mainPlayer.state.activities.extraA.gh.tab1.dayKey = "2020-01-01";
    const t1NextDay = (await s1.call(dispatch, 22252)).decoded;
    assert.equal(t1NextDay.status, 0);
    assert.equal(t1NextDay.reward.length, 0);
    assert.equal(bagCount(core, 9999995), couponBeforeRollover);

    // Tab 5 one-time coupon (gh_charge_cfg[1][3].v2a3lue = 100)
    assert.equal((await s1.call(dispatch, 22254)).decoded.status, 0);
    const limBefore = bagCount(core, 9999996);
    assert.equal((await s1.call(dispatch, 22255)).decoded.res, 1);
    assert.equal(bagCount(core, 9999996), limBefore + 100);
    assert.equal((await s1.call(dispatch, 22254)).decoded.status, 1);
    assert.equal((await s1.call(dispatch, 22255)).decoded.res, 0);

    // Tab 2 big direct buy (10011370 -> charge_id 264006)
    assert.equal((await s1.call(dispatch, 32316, { activity_id: 10011370 })).decoded.status, 0);
    mainPlayer.state.economy.recharge.purchased["264006"] = 1;
    const c995Before = bagCount(core, 9999995);
    assert.equal((await s1.call(dispatch, 32316, { activity_id: 10011370 })).decoded.status, 1);
    assert.equal(bagCount(core, 9999995), c995Before + 1280);
    assert.equal((await s1.call(dispatch, 32316, { activity_id: 10011370 })).decoded.status, 1);
    assert.equal(bagCount(core, 9999995), c995Before + 1280);

    // Tab 4 unknown activity does not pollute state
    const badT4 = (await s1.call(dispatch, 32317, { activity_id: 999999 })).decoded;
    assert.equal(badT4.list.length, 0);
    assert.equal(mainPlayer.state.activities.extraA.gh.tab4.acts["999999"], undefined);

    // Tab 4 direct buy chain (10011380): gift 1 (free) -> 2 (free) -> 3 (paid 264007) -> progress 1 (need 3)
    const t4Init = (await s1.call(dispatch, 32317, { activity_id: 10011380 })).decoded;
    assert.equal(t4Init.list[0].gift_id, 1);
    assert.equal(t4Init.list[0].status, 1);
    assert.equal(t4Init.list[1].status, 0);
    assert.equal((await s1.call(dispatch, 32318, { activity_id: 10011380, gift_id: 2 })).decoded.code, 0);
    assert.equal((await s1.call(dispatch, 32318, { activity_id: 10011380, gift_id: 1 })).decoded.code, 1);
    assert.equal((await s1.call(dispatch, 32318, { activity_id: 10011380, gift_id: 1 })).decoded.code, 0);
    assert.equal((await s1.call(dispatch, 32318, { activity_id: 10011380, gift_id: 2 })).decoded.code, 1);
    // Unpaid gift 3 rejected
    assert.equal((await s1.call(dispatch, 32318, { activity_id: 10011380, gift_id: 3 })).decoded.code, 0);
    // Progress 1 needs 3
    assert.equal((await s1.call(dispatch, 32319, { activity_id: 10011380, id: 1 })).decoded.code, 0);
    // Paid gift 3 via economy.recharge.purchased -> 32318 claims it directly with code=1
    mainPlayer.state.economy.recharge.purchased["264007"] = 1;
    assert.equal((await s1.call(dispatch, 32318, { activity_id: 10011380, gift_id: 3 })).decoded.code, 1);
    assert.equal((await s1.call(dispatch, 32318, { activity_id: 10011380, gift_id: 3 })).decoded.code, 0);
    // Now progress == 3 -> claim milestone 1 (1000006 x1)
    const mBefore = bagCount(core, 1000006);
    assert.equal((await s1.call(dispatch, 32319, { activity_id: 10011380, id: 1 })).decoded.code, 1);
    assert.equal(bagCount(core, 1000006), mBefore + 1);
    assert.equal((await s1.call(dispatch, 32319, { activity_id: 10011380, id: 1 })).decoded.code, 0);
    assert.equal((await s1.call(dispatch, 32319, { activity_id: 10011380, id: 2 })).decoded.code, 0);
  });

  await t.test("zbookctrl (23700-23709): activate, wildcard, star up, bookmark, skill, reset+refund", async () => {
    const g0 = (await s1.call(dispatch, 23700)).decoded;
    assert.equal(g0.g2r3oup_list.length, 3);
    assert.equal((await s1.call(dispatch, 23701)).decoded.g2r3oup_id, 1);
    assert.equal((await s1.call(dispatch, 23709)).decoded.g2r3oup_list.length, 3);

    // Invalid soul & insufficient material rejected
    assert.equal((await s1.call(dispatch, 23702, { s2o3ul_id: 99999 })).decoded.r2e3s, 0);
    assert.equal((await s1.call(dispatch, 23702, { s2o3ul_id: 1001 })).decoded.r2e3s, 0);

    // Exact material activate 1001 (170102010 x1)
    addBagItem(core, 170102010, 3, config);
    const act1 = await s1.call(dispatch, 23702, { s2o3ul_id: 1001 });
    assert.equal(act1.decoded.r2e3s, 1);
    assert.ok(act1.pushes.some((p) => p.id === 23701));
    assert.ok(act1.pushes.some((p) => p.id === 23709));
    assert.equal(bagCount(core, 170102010), 2);
    assert.equal((await s1.call(dispatch, 23702, { s2o3ul_id: 1001 })).decoded.r2e3s, 0);

    // Wildcard fallback activate 1002 (color 4 -> cost 80 of currency 26)
    addCurrency(core, "z2h3uan_book_coin", 100);
    const wcBefore = getCurrency(core, "z2h3uan_book_coin");
    assert.equal((await s1.call(dispatch, 23702, { s2o3ul_id: 1002 })).decoded.r2e3s, 1);
    assert.equal(getCurrency(core, "z2h3uan_book_coin"), wcBefore - 80);

    // Star up blocked below level 85
    assert.equal((await s1.call(dispatch, 23703, { s2o3ul_id: 1001 })).decoded.r2e3s, 0);
    mainPlayer.level = 85;
    assert.equal((await s1.call(dispatch, 23703, { s2o3ul_id: 1001 })).decoded.r2e3s, 1);
    assert.equal(bagCount(core, 170102010), 1);

    // Bookmark validation & toggle
    assert.equal((await s1.call(dispatch, 23707, { s2o3ul_id: 1001, t2y3pe: 9 })).decoded.r2e3s, 0);
    assert.equal((await s1.call(dispatch, 23707, { s2o3ul_id: 1001, t2y3pe: 1 })).decoded.r2e3s, 1);
    assert.deepEqual((await s1.call(dispatch, 23701)).decoded.c2o3llect_list.map((x) => x.s2o3ul_id), [1001]);
    assert.equal((await s1.call(dispatch, 23707, { s2o3ul_id: 1001, t2y3pe: 0 })).decoded.r2e3s, 1);
    assert.equal((await s1.call(dispatch, 23701)).decoded.c2o3llect_list.length, 0);

    // Skill 101 needs soulValue 30 (step 1) and 90 (step 2)
    addBagItem(core, 20110501, 5, config);
    assert.equal((await s1.call(dispatch, 23704, { g2r3oup_id: 1, s2k3ill_id: 101 })).decoded.r2e3s, 0);
    // Seed enough souls in group 1 for skill value >= 90
    const g1State = mainPlayer.state.activities.extraA.zbook.groups["1"];
    for (let i = 1003; i <= 1099; i++) {
      if (config.get("z4h5uan_book_cfg")["3"][String(i * 100)]) g1State.souls[String(i)] = 0;
    }
    const skAct = await s1.call(dispatch, 23704, { g2r3oup_id: 1, s2k3ill_id: 101 });
    assert.equal(skAct.decoded.r2e3s, 1);
    assert.equal((await s1.call(dispatch, 23704, { g2r3oup_id: 1, s2k3ill_id: 101 })).decoded.r2e3s, 0);
    assert.equal((await s1.call(dispatch, 23705, { g2r3oup_id: 1, s2k3ill_id: 101 })).decoded.r2e3s, 1);
    assert.equal(bagCount(core, 20110501), 3);

    // Reset single skill refunds 2 of 20110501
    assert.equal((await s1.call(dispatch, 23708, { g2r3oup_id: 1, s2k3ill_id: 101 })).decoded.r2e3s, 1);
    assert.equal(bagCount(core, 20110501), 5);
    assert.equal((await s1.call(dispatch, 23708, { g2r3oup_id: 1, s2k3ill_id: 101 })).decoded.r2e3s, 0);

    // Reset group 1 refunds souls & sets cooldown
    g1State.souls = { "1001": 1 };
    const beforeReset = bagCount(core, 170102010);
    assert.equal((await s1.call(dispatch, 23706, { g2r3oup_id: 1 })).decoded.r2e3s, 1);
    assert.equal(bagCount(core, 170102010), beforeReset + 2);
    // Cooldown rejects immediate reset
    g1State.souls = { "1001": 0 };
    assert.equal((await s1.call(dispatch, 23706, { g2r3oup_id: 1 })).decoded.r2e3s, 0);
    // After cooldown, resetting empty group fails cleanly
    g1State.nextReset = Math.floor(Date.now() / 1000) - 1;
    g1State.souls = {};
    assert.equal((await s1.call(dispatch, 23706, { g2r3oup_id: 1 })).decoded.r2e3s, 0);
  });

  await t.test("pmactctrl (23807-23822): platform tasks, alipay chain, ks partial, wx progress, no regression", async () => {
    // 23807 / 23808
    const p0 = (await s1.call(dispatch, 23807)).decoded;
    assert.ok(p0.list.some((x) => x.id === 4));
    assert.equal((await s1.call(dispatch, 23808, { id: 9999, op: 1 })).decoded.res, 0);
    assert.equal((await s1.call(dispatch, 23808, { id: 4, op: 9 })).decoded.res, 0);
    assert.equal((await s1.call(dispatch, 23808, { id: 4, op: 2 })).decoded.res, 0);
    assert.equal((await s1.call(dispatch, 23808, { id: 4, op: 1 })).decoded.res, 1);
    const t4Before = bagCount(core, 20210100);
    assert.equal((await s1.call(dispatch, 23808, { id: 4, op: 2 })).decoded.res, 1);
    assert.equal(bagCount(core, 20210100), t4Before + 3);
    assert.equal((await s1.call(dispatch, 23808, { id: 4, op: 2 })).decoded.res, 0);
    // No regression: op=1 after claimed must fail
    assert.equal((await s1.call(dispatch, 23808, { id: 4, op: 1 })).decoded.res, 0);

    // 23811 / 23812 alipay revisit with prerequisite fid=1 for id=2
    assert.equal((await s1.call(dispatch, 23812, { id: 2, do: 1 })).decoded.res, 0);
    assert.equal((await s1.call(dispatch, 23812, { id: 1, do: 1 })).decoded.res, 1);
    assert.equal((await s1.call(dispatch, 23812, { id: 1, do: 2 })).decoded.res, 1);
    assert.equal((await s1.call(dispatch, 23812, { id: 1, do: 1 })).decoded.res, 0); // no regression
    assert.equal((await s1.call(dispatch, 23812, { id: 2, do: 1 })).decoded.res, 1);
    assert.equal((await s1.call(dispatch, 23812, { id: 2, do: 2 })).decoded.res, 1);

    // 23815 subsidy JSON
    const sub = (await s1.call(dispatch, 23815, { os: "android" })).decoded;
    assert.equal(sub.code, 1);
    const parsedSub = JSON.parse(sub.data);
    assert.equal(parsedSub.hasSubsidy, false);

    // 23816 / 23817 ks game circle
    const ks0 = (await s1.call(dispatch, 23816, { openid: "ks-openid" })).decoded;
    assert.ok(ks0.list.some((x) => x.type === 2));
    const matBefore = bagCount(core, 20110101);
    assert.equal((await s1.call(dispatch, 23817, { type: 2 })).decoded.code, 1);
    assert.equal(bagCount(core, 20110101), matBefore + 100);
    assert.equal((await s1.call(dispatch, 23817, { type: 2 })).decoded.code, 0);

    // Daily rollover resets alipay id=2 (reset=1) & ksGame, preserves alipay id=1 (reset=0)
    mainPlayer.state.activities.extraA.pmact.dayKey = "2020-01-01";
    const aliAfter = (await s1.call(dispatch, 23811)).decoded.list;
    assert.equal(aliAfter.find((x) => x.id === 1)?.state, 2);
    assert.equal(aliAfter.find((x) => x.id === 2)?.state, 0);
    assert.equal((await s1.call(dispatch, 23816, { openid: "ks-openid" })).decoded.list.find((x) => x.type === 2)?.state, 0);

    // 23820 / 23821 / 23822 wechat game circle
    assert.equal((await s1.call(dispatch, 23821, { id: 1 })).decoded.code, 0);
    assert.equal((await s1.call(dispatch, 23822, { task_list: [{ id: 1, value: 1 }] })).decoded.code, 1);
    const wx1 = (await s1.call(dispatch, 23820)).decoded.task_list.find((x) => x.id === 1);
    assert.equal(wx1.status, 1);
    const wxItemBefore = bagCount(core, 1004001);
    assert.equal((await s1.call(dispatch, 23821, { id: 1 })).decoded.code, 1);
    assert.equal(bagCount(core, 1004001), wxItemBefore + 10);
    assert.equal((await s1.call(dispatch, 23821, { id: 1 })).decoded.code, 0);
    await s1.call(dispatch, 23822, { task_list: [{ id: 1, value: 5 }] });
    assert.equal((await s1.call(dispatch, 23820)).decoded.task_list.find((x) => x.id === 1).status, 2);
  });

  await t.test("yytxctrl (18200-18223): match, battle, revenge, global rank/guild logs, tasks, gifts, energy", async () => {
    const act = (await s1.call(dispatch, 18200)).decoded;
    assert.equal(act.status, 1);
    assert.ok(act.end_time > act.start_time);

    const p0 = (await s1.call(dispatch, 18201)).decoded;
    assert.equal(p0.energy, 30);
    assert.equal(p0.energy_end_time, 0);

    // Match 3 opponents (raid_cfg[1].e2n3emy_num = 3)
    const mRes = await s1.call(dispatch, 18203);
    assert.equal(mRes.decoded.code, 1);
    const enemyPush = mRes.pushes.find((p) => p.id === 18202);
    assert.equal(enemyPush.decoded.enemy_list.length, 3);
    const firstEnemy = enemyPush.decoded.enemy_list[0];

    // Attack invalid index rejected
    assert.equal((await s1.call(dispatch, 18204, { index: 999, player_id: "0~0", is_skip: 1, aid_list: [] })).decoded.code, 0);

    // Attack valid enemy -> emits 18208, 18201, 18202, 18217
    const coinBefore = bagCount(core, 20300101);
    const atk = await s1.call(dispatch, 18204, {
      index: firstEnemy.index,
      player_id: firstEnemy.player_id,
      is_skip: 1,
      aid_list: [],
    });
    assert.equal(atk.decoded.code, 1);
    const push18208 = atk.pushes.find((p) => p.id === 18208);
    assert.ok(push18208 && push18208.decoded.result === 1, "expected 18208 victory push");
    assert.ok(push18208.decoded.objects.length === 2, "expected 2 battle sides in 18208 objects");
    assert.ok(push18208.decoded.objects[0].h2e3ros.length >= 1, "expected attacker heroes in 18208");
    assert.ok(push18208.decoded.objects[1].h2e3ros.length >= 1, "expected defender units in 18208");
    assert.ok(push18208.decoded.p_stat.length >= 2, "expected p_stat entries in 18208");
    assert.ok(push18208.decoded.round_end >= 1 && push18208.decoded.round_max >= 1, "expected real round counts");
    const atkReplayId = toNum(push18208.decoded.replay_id, 0);
    assert.ok(mainPlayer.state.miscExt?.battle?.replays?.[String(atkReplayId)], "expected saved replay for 18204");
    assert.ok(atk.pushes.some((p) => p.id === 18201));
    assert.ok(atk.pushes.some((p) => p.id === 18202 && p.decoded.enemy_list.length === 2));
    assert.ok(atk.pushes.some((p) => p.id === 18217));
    assert.equal(bagCount(core, 20300101), coinBefore + 300);

    // Personal & guild logs populated
    const pLogs = (await s1.call(dispatch, 18206, { from: 2 })).decoded;
    assert.equal(pLogs.from, 2);
    assert.ok(pLogs.list.length >= 1);
    const gLogs = (await s1.call(dispatch, 18205)).decoded;
    assert.ok(gLogs.list.length >= 1);

    // Challenge target lookup from log
    const logIdx = pLogs.list[0].index;
    const look = (await s1.call(dispatch, 18222, { index: logIdx })).decoded;
    assert.equal(look.code, 1);
    assert.equal(look.enemy_list.length, 1);
    assert.equal(look.enemy_list[0].add_score, Math.max(120, Math.floor(pLogs.list[0].score * 0.2)));

    // Revenge on valid log succeeds; invalid rejected
    assert.equal((await s1.call(dispatch, 18207, { index: 9999, player_id: "0~0", is_skip: 1, aid_list: [] })).decoded.code, 0);
    const rev = await s1.call(dispatch, 18207, { index: logIdx, player_id: pLogs.list[0].player_id, is_skip: 1, aid_list: [] });
    assert.equal(rev.decoded.code, 1);
    const rev18208 = rev.pushes.find((p) => p.id === 18208);
    assert.ok(rev18208, "expected 18208 push on revenge");
    assert.ok(rev18208.decoded.objects[0].h2e3ros.length >= 1, "expected attacker heroes in revenge 18208");
    assert.ok(rev18208.decoded.p_stat.length >= 2, "expected p_stat in revenge 18208");
    const revReplayId = toNum(rev18208.decoded.replay_id, 0);
    assert.notEqual(revReplayId, atkReplayId, "expected unique replay_id for revenge");
    assert.ok(mainPlayer.state.miscExt?.battle?.replays?.[String(revReplayId)], "expected saved replay for 18207");

    // Fight remaining 2 enemies + 2 more revenges = 30 total energy spent -> task 101 unlocked
    const remEnemies = (await s1.call(dispatch, 18202)).decoded.enemy_list;
    for (const e of remEnemies) {
      await s1.call(dispatch, 18204, { index: e.index, player_id: e.player_id, is_skip: 1, aid_list: [] });
    }
    await s1.call(dispatch, 18207, { index: logIdx, player_id: pLogs.list[0].player_id, is_skip: 1, aid_list: [] });
    await s1.call(dispatch, 18207, { index: logIdx, player_id: pLogs.list[0].player_id, is_skip: 1, aid_list: [] });
    // Energy is now 0 -> attack rejected without mutating enemies
    assert.equal((await s1.call(dispatch, 18207, { index: logIdx, player_id: pLogs.list[0].player_id, is_skip: 1, aid_list: [] })).decoded.code, 0);

    // Task 101 (spend 30 energy) claimable; recharge order syncs task 501 (60 charge_gold)
    mainPlayer.state.economy.recharge.orders.push({
      orderId: "ord-yytx-1",
      chargeId: 264001,
      status: "delivered",
      deliveredAt: Date.now(),
    });
    const refTask = await s1.call(dispatch, 18213);
    const tList = refTask.pushes.find((p) => p.id === 18211).decoded.task_list;
    assert.equal(tList.find((x) => x.id === 101)?.status, 1);
    assert.equal(tList.find((x) => x.id === 501)?.status, 1);
    const cBefore101 = bagCount(core, 20300101);
    assert.equal((await s1.call(dispatch, 18212, { task_id: 101 })).decoded.code, 1);
    assert.equal(bagCount(core, 20300101), cBefore101 + 300);
    assert.equal((await s1.call(dispatch, 18212, { task_id: 101 })).decoded.code, 0);
    const eBefore501 = bagCount(core, 20300002);
    assert.equal((await s1.call(dispatch, 18212, { task_id: 501 })).decoded.code, 1);
    assert.equal(bagCount(core, 20300002), eBefore501 + 5);

    // Buy energy (18221) rejects invalid / over-limit / insufficient
    assert.equal((await s1.call(dispatch, 18221, { num: 0 })).decoded.code, 0);
    assert.equal((await s1.call(dispatch, 18221, { num: 31 })).decoded.code, 0);
    assert.equal((await s1.call(dispatch, 18221, { num: 5 })).decoded.code, 1);
    assert.equal((await s1.call(dispatch, 18201)).decoded.energy, 5);

    // Buy curated gift 1 (50 diamonds, limit 5)
    const gList = (await s1.call(dispatch, 18215)).decoded.list;
    assert.equal(gList.length, 3);
    assert.equal((await s1.call(dispatch, 18216, { gift_id: 999 })).decoded.code, 0);
    for (let i = 0; i < 5; i++) {
      assert.equal((await s1.call(dispatch, 18216, { gift_id: 1 })).decoded.code, 1);
    }
    assert.equal((await s1.call(dispatch, 18216, { gift_id: 1 })).decoded.code, 0);

    // Score snapshot, FC snapshot, passive hook score, notifications
    assert.ok(toNum((await s1.call(dispatch, 18217)).decoded.score) > 1000);
    core.f2c = 150000;
    const fcSnap = (await s1.call(dispatch, 18219)).decoded;
    assert.equal(toNum(fcSnap.fc1), 120000);
    assert.equal(toNum(fcSnap.fc2), 150000);
    mainPlayer.state.activities.extraA.yytx.lastHookMs = Date.now() - 60000;
    const scBeforeHook = mainPlayer.state.activities.extraA.yytx.score;
    const hookRes = (await s1.call(dispatch, 18220)).decoded;
    assert.ok(hookRes.score > scBeforeHook);
    assert.ok(Array.isArray((await s1.call(dispatch, 18223)).decoded.list));

    // Second player in same guild shares guild logs and appears in 18209 / 18210 / 18218
    const p2Acc = store.getOrCreateAccount("extra-a-p2", { channel: "local" });
    const p2 = store.createPlayer("extra-a-p2", { name: "同盟队友", sex: 2 });
    p2.state.social = { guildId: 77, guildName: "测试联盟" };
    const { core: c2 } = ensureCore(p2, config);
    c2.f2c = 90000;
    store.savePlayer(p2);
    const s2 = makeSession(protocol, p2Acc, p2);
    await s2.call(dispatch, 18201);
    const pRank = (await s1.call(dispatch, 18209)).decoded;
    assert.ok(pRank.rank_list.length >= 2);
    assert.equal(pRank.pos, 1);
    const gRank = (await s1.call(dispatch, 18210)).decoded;
    assert.equal(gRank.pos, 1);
    assert.equal(gRank.rank_list.length, 1);
    const members = (await s1.call(dispatch, 18218)).decoded.members;
    assert.equal(members.length, 2);
    assert.ok((await s2.call(dispatch, 18205)).decoded.list.length >= 1, "guildmate should see shared guild logs");
    assert.equal(todayKey(Date.now()), mainPlayer.state.activities.extraA.yytx.dayKey);

    // Scheduler daily reset updates online player and pushes 18201
    const yytxBackup = structuredClone(mainPlayer.state.activities.extraA.yytx);
    hub.attach(s1.session);
    s1.sent.length = 0;
    const futureMs = Date.now() + 86400 * 1000;
    mainPlayer.state.activities.extraA.yytx.dailyScore = 999;
    mainPlayer.state.activities.extraA.yytx.energySpentDaily = 30;
    await scheduler.runTick(futureMs);
    assert.equal(mainPlayer.state.activities.extraA.yytx.dailyScore, 0);
    assert.equal(mainPlayer.state.activities.extraA.yytx.energySpentDaily, 0);
    assert.equal(mainPlayer.state.activities.extraA.yytx.giftBought["1"], undefined);
    assert.equal(mainPlayer.state.activities.extraA.yytx.dayKey, todayKey(futureMs));
    assert.ok(s1.sent.some((m) => m.id === 18201), "expected scheduler to push 18201 to online player");
    hub.detach(s1.session);
    // Restore today's snapshot for restart persistence assertion
    mainPlayer.state.activities.extraA.yytx = yytxBackup;
    store.savePlayer(mainPlayer);
  });

  await t.test("restart persistence via fresh store + dispatcher", async () => {
    const h2 = makeHarness(dataDir, protocol, config);
    await actExtraA.register(h2.dispatch, { protocol, store: h2.store, config, log: h2.log });
    const acc2 = h2.store.getAccount("extra-a-main");
    const player2 = h2.store.getPlayer(mainPlayer.id);
    assert.ok(acc2 && player2);
    const sReload = makeSession(protocol, acc2, player2);

    const on = (await sReload.call(h2.dispatch, 22200)).decoded;
    assert.equal(on.d2a3y, 2);
    assert.deepEqual(on.r2e3ward.map((r) => r.i2d), [101, 102]);

    assert.equal((await sReload.call(h2.dispatch, 22254)).decoded.status, 1);
    assert.equal((await sReload.call(h2.dispatch, 32316, { activity_id: 10011370 })).decoded.status, 1);
    assert.equal((await sReload.call(h2.dispatch, 32317, { activity_id: 10011380 })).decoded.now_progress, 3);

    const pm = (await sReload.call(h2.dispatch, 23807)).decoded;
    assert.equal(pm.list.find((x) => x.id === 4)?.status, 2);
    const wx = (await sReload.call(h2.dispatch, 23820)).decoded;
    assert.equal(wx.task_list.find((x) => x.id === 1)?.status, 2);

    const yytx = (await sReload.call(h2.dispatch, 18201)).decoded;
    assert.equal(yytx.rank, 1);
    assert.equal(yytx.guild_rank, 1);
    assert.ok(yytx.score > 1000);
    assert.equal((await sReload.call(h2.dispatch, 18215)).decoded.list.find((x) => x.gift_id === 1)?.count, 5);
  });
});
