// Comprehensive tests for systems/slg/land.js (all 78 protocol IDs)
// Uses real codec, real configs, temp dataDir store, and real dispatcher.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadProtocol,
  encodeFields,
  decodeFields,
  buildCSFrame,
  parseCSFrame,
  buildSCFrame,
  parseSCFrame,
} from "../../src/codec/index.js";
import { loadConfigs } from "../../src/config/index.js";
import { createStore } from "../../src/storage/index.js";
import { createDispatcher } from "../../src/systems/dispatch.js";
import { createSessionHub } from "../../src/ws/hub.js";
import { createScheduler } from "../../src/systems/scheduler.js";
import {
  ensureCore,
  addBagItem,
  bagCount,
  addCurrency,
  getCurrency,
} from "../../src/systems/core/state.js";
import land from "../../src/systems/slg/land.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(HERE, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");
const protocol = loadProtocol(PROTO_PATH);
const realConfig = await loadConfigs(PROJECT_ROOT);

const JXJZ_IDS = [
  ...Array.from({ length: 25 }, (_, i) => 31700 + i),
  31726, 31727, 31728, 31729, 31730,
];
const HILLTOP_IDS = [
  31800, 31801, 31802, 31803, 31805, 31806, 31807, 31808, 31809,
  31810, 31811, 31812, 31813, 31814, 31815, 31816, 31817,
];
const GRANARY_IDS = [
  31900, 31901, 31902, 31903, 31904, 31905, 31906, 31908, 31909, 31910,
];
const HOLYLAND_IDS = [
  32100, 32101, 32102, 32103, 32104, 32105, 32106, 32107, 32108, 32109,
  32111, 32112, 32113, 32114, 32115, 32116, 32117, 32118, 32119, 32120, 32121,
];
const ALL_IDS = [...JXJZ_IDS, ...HILLTOP_IDS, ...GRANARY_IDS, ...HOLYLAND_IDS];
const EXPECTED_PARTIAL_IDS = new Set([31726, 31727, 32100, 32101]);

const BASE_NOW = Date.UTC(2026, 11, 20, 12, 0, 0);
const DAY_MS = 24 * 60 * 60 * 1000;

function int64Num(v) {
  if (typeof v === "string" && v.includes("~")) {
    const [hi, lo] = v.split("~").map(Number);
    return hi * 4294967296 + lo;
  }
  return Number(v);
}

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-slg-land-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function openEnv(dataDir, config = realConfig) {
  const store = createStore({ dataDir, log: () => {} });
  const hub = createSessionHub({ protocol, store, log: () => {} });
  const scheduler = createScheduler({ tickMs: 30000, log: () => {}, ctx: { store, config, protocol, hub } });
  const dispatch = createDispatcher({ protocol, store, config, hub, scheduler, log: () => {} });
  const { registered } = await land.register(dispatch, { protocol, store, config, hub, scheduler, log: () => {} });
  return { store, hub, scheduler, dispatch, registered };
}

function makePlayer(env, uid, name, level = 55, fc = 250000) {
  const account = env.store.getOrCreateAccount(uid, { channel: "local" });
  const p = env.store.createPlayer(uid, { name, sex: 1 });
  p.level = level;
  const { core } = ensureCore(p, realConfig);
  core.f2c = fc;
  core.openDay = 1;
  env.store.savePlayer(p);
  return { account, player: p };
}

function reloadPlayer(env, playerId) {
  return env.store.getPlayer(playerId);
}

async function callProto(env, account, player, id, body = {}, now = BASE_NOW) {
  const csFields = protocol.c1tos2.get(id);
  assert.ok(csFields, `missing CS schema for ${id}`);
  const csBytes = encodeFields(csFields, body);
  const csFrame = buildCSFrame(id, csBytes);
  const parsedCs = parseCSFrame(csFrame);
  assert.ok(parsedCs && parsedCs.id === id, `CS frame parse failed for ${id}`);
  const csData = decodeFields(csFields, parsedCs.payload);

  const sent = [];
  const session = {
    account,
    player,
    send(rid, payload) {
      const scFields = protocol.s1toc2.get(rid);
      assert.ok(scFields, `missing SC schema for ${rid}`);
      const scBytes = encodeFields(scFields, payload);
      const scFrame = buildSCFrame(rid, scBytes);
      const parsedSc = parseSCFrame(scFrame);
      assert.ok(parsedSc && parsedSc.id === rid, `SC frame parse failed for ${rid}`);
      const scData = decodeFields(scFields, parsedSc.codec);
      sent.push({ id: rid, data: scData });
    },
  };

  // Inject deterministic ctx.now by temporarily patching Date.now around invoke
  const origDateNow = Date.now;
  Date.now = () => now;
  try {
    await env.dispatch.invoke(session, id, csData);
  } finally {
    Date.now = origDateNow;
  }

  const stat = env.dispatch.stats.get(id);
  assert.equal(stat?.errors || 0, 0, `dispatch error occurred for ${id}`);
  const main = sent.find((m) => m.id === id);
  assert.ok(main, `handler ${id} did not emit reply for ${id}`);
  const pushes = sent.filter((m) => m.id !== id);
  return { data: main.data, pushes, sent };
}

function assertMatchesSchemaTypes(fields, obj, label) {
  assert.ok(obj && typeof obj === "object", `${label}: expected object`);
  for (const f of fields || []) {
    const val = obj[f.name];
    assert.notEqual(val, undefined, `${label}.${f.name}: missing field`);
    if (f.type === "array") {
      assert.ok(Array.isArray(val), `${label}.${f.name}: expected array`);
      for (let i = 0; i < val.length; i++) {
        assertMatchesSchemaTypes(f.fields || [], val[i], `${label}.${f.name}[${i}]`);
      }
    } else if (f.type === "int64") {
      assert.equal(typeof val, "string", `${label}.${f.name}: expected int64 string`);
      assert.ok(val.includes("~"), `${label}.${f.name}: expected hi~lo format, got ${val}`);
    } else if (f.type === "string") {
      assert.equal(typeof val, "string", `${label}.${f.name}: expected string`);
    } else {
      assert.equal(typeof val, "number", `${label}.${f.name}: expected number`);
      assert.ok(Number.isFinite(val), `${label}.${f.name}: expected finite number`);
    }
  }
}

test("registers exactly 78 handlers with honest statuses and full codec round-trip", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const { account, player } = makePlayer(env, "u_rt", "RoundTripHero", 60, 20000);

  assert.equal(ALL_IDS.length, 78);
  assert.equal(env.registered, 78);

  let implCount = 0;
  let partialCount = 0;
  for (const id of ALL_IDS) {
    assert.ok(env.dispatch.handlers.has(id), `missing handler ${id}`);
    const meta = env.dispatch.metas.get(id);
    assert.equal(meta.path, "systems/slg/land.js", `bad path for ${id}`);
    if (EXPECTED_PARTIAL_IDS.has(id)) {
      assert.equal(meta.status, "partial", `expected partial for ${id}`);
      partialCount++;
    } else {
      assert.equal(meta.status, "implemented", `expected implemented for ${id}`);
      implCount++;
    }
  }
  assert.equal(implCount, 74);
  assert.equal(partialCount, 4);

  const sampleBodies = {
    31702: { p2l3ayer_id: "0~0" },
    31703: { h2e3ro_turn: 1 },
    31704: { b2a3se_id: 0 },
    31708: { g2o3ods_id: 101 },
    31709: { p2o3s: 1, t2y3pe: 1 },
    31710: { p2o3s_list: [], b2e3ast_list: [] },
    31716: { j2x3_id: 1 },
    31718: { b2e3ast_id: 4001 },
    31719: { s2t3ep: 12 },
    31720: { t2y3pe: 0 },
    31723: { t2a3sk_id: 1 },
    31724: { h2e3ro_list: [] },
    31727: { gift_id: 1 },
    31730: { mut_num: 0 },
    31803: { r2a3nk: 1, p2l3ayer_id: "0~930001", e2n3emy_name: "" },
    31805: { t2i3mes: 1 },
    31806: { t2i3mes: 1 },
    31807: { t2y3pe: 1, p2l3ayer_id: "0~930001" },
    31813: { r2o3om: 1 },
    31814: { s2t3age: 5, r2o3om: 1 },
    31815: { i2d: "0~930001" },
    31817: { i2d: 1, n2u3m: 1 },
    31900: { i2d: "0~0", s2e3rver_id: 1 },
    31904: { i2d: "0~930001", t2y3pe: 1 },
    31905: { t2y3pe: 1 },
    31909: { c2h3annel: 3 },
    32101: { grade_rewards: [] },
    32102: { buy_num: 1 },
    32106: { id: 1001, num: 1, period: 1 },
    32115: { tar_id: "0~930001", coin: 10 },
    32120: { player_id: "0~930001" },
  };

  for (const id of ALL_IDS) {
    const { data } = await callProto(env, account, player, id, sampleBodies[id] || {});
    assertMatchesSchemaTypes(protocol.s1toc2.get(id), data, `SC_${id}`);
  }

  // Verify real hero base IDs are used (regression check for h4e5ro_cfg["2"] vs ["1"])
  const hl32107 = await callProto(env, account, player, 32107);
  assert.ok(hl32107.data.pk_list.length >= 2);
  for (const p of hl32107.data.pk_list) {
    assert.ok(p.hero.length > 0, "holyland hero list must be non-empty");
    for (const h of p.hero) {
      assert.ok(h.id > 0, "holyland hero.id must be nonzero");
      assert.ok(h.base_id >= 100000, `holyland hero.base_id must be real hero ID, got ${h.base_id}`);
      assert.ok(h.lev > 0 && h.star > 0 && h.pos > 0, "holyland hero fields must be populated");
    }
  }
  const ht31813 = await callProto(env, account, player, 31813, { r2o3om: 1 });
  for (const side of ht31813.data.b2a3ttle) {
    assert.ok(side.h2e3ro.length > 0);
    for (const h of side.h2e3ro) {
      assert.ok(h.b2a3se_id >= 100000, `hilltop hero b2a3se_id must be real hero ID, got ${h.b2a3se_id}`);
    }
  }
});

test("granary full lifecycle, cross-player interact, help validation, daily reset, and deleted target safety", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const a = makePlayer(env, "u_g_a", "CartOwnerA", 55, 100000);
  const b = makePlayer(env, "u_g_b", "CartOwnerB", 55, 90000);
  const { core: coreA } = ensureCore(a.player, realConfig);
  const { core: coreB } = ensureCore(b.player, realConfig);
  const initGoldA = getCurrency(coreA, "g2o3ld");

  // Initial state (real config t4r5ansport_goods_cfg[1])
  const info0 = (await callProto(env, a.account, a.player, 31900, { i2d: "0~0", s2e3rver_id: 1 })).data;
  assert.equal(info0.s2t3ate, 0);
  assert.equal(info0.s2e3curity, 100);
  assert.equal(info0.t2r3ansport_times, 3);
  assert.equal(info0.r2e3fresh_times, 3);
  assert.equal(info0.d2i3sturb_times, 5);
  assert.equal(info0.a2s3sist_times, 5);

  // Help request rejected at full security and invalid channel
  const helpFull = (await callProto(env, a.account, a.player, 31909, { c2h3annel: 3 })).data;
  assert.equal(helpFull.c2o3de, 0);
  const helpBadCh = (await callProto(env, a.account, a.player, 31909, { c2h3annel: 0 })).data;
  assert.equal(helpBadCh.c2o3de, 0);
  const helpNoGuild = (await callProto(env, a.account, a.player, 31909, { c2h3annel: 4 })).data;
  assert.equal(helpNoGuild.c2o3de, 0);

  // Refresh free times then buy refresh (costs 10 diamond per cfg[2][1])
  let curHorse = info0.h2o3rse;
  for (let i = 0; i < 3 && curHorse < 3; i++) {
    const r = (await callProto(env, a.account, a.player, 31901, {}, BASE_NOW + i * 1000)).data;
    assert.equal(r.c2o3de, 1);
    curHorse = r.h2o3rse;
  }
  if (curHorse < 3) {
    const buyR = (await callProto(env, a.account, a.player, 31902)).data;
    assert.equal(buyR.c2o3de, 1);
    assert.equal(buyR.b2u3y_times, 1);
    assert.equal(getCurrency(coreA, "g2o3ld"), initGoldA - 10);
  }

  // Start transport
  const start1 = (await callProto(env, a.account, a.player, 31903)).data;
  assert.equal(start1.c2o3de, 1);
  assert.equal(start1.s2t3ate, 1);
  assert.equal(start1.t2r3ansport_times, 2);

  // Cannot start twice or refresh/buy while in transit
  assert.equal((await callProto(env, a.account, a.player, 31903)).data.c2o3de, 0);
  assert.equal((await callProto(env, a.account, a.player, 31901)).data.c2o3de, 0);
  assert.equal((await callProto(env, a.account, a.player, 31902)).data.c2o3de, 0);

  // Cannot self-disturb
  const selfDist = (await callProto(env, a.account, a.player, 31904, { i2d: `0~${a.player.id}`, t2y3pe: 1 })).data;
  assert.equal(selfDist.c2o3de, 0);

  // B cannot assist A at 100 security (prevents free reward farming)
  const assistFull = (await callProto(env, b.account, b.player, 31904, { i2d: `0~${a.player.id}`, t2y3pe: 2 })).data;
  assert.equal(assistFull.c2o3de, 0);

  // B disturbs A (-10 security -> 90), gains reward {1,30},{20130100,1}
  const bGold0 = getCurrency(coreB, "g2o3ld");
  const bScroll0 = bagCount(coreB, 20130100);
  const dist1 = (await callProto(env, b.account, b.player, 31904, { i2d: `0~${a.player.id}`, t2y3pe: 1 })).data;
  assert.equal(dist1.c2o3de, 1);
  assert.equal(dist1.v2a3lue, -10);
  assert.equal(dist1.d2i3sturb_times, 4);
  assert.equal(getCurrency(coreB, "g2o3ld"), bGold0 + 30);
  assert.equal(bagCount(coreB, 20130100), bScroll0 + 1);

  // Cooldown blocks immediate second interact
  const distCd = (await callProto(env, b.account, b.player, 31904, { i2d: `0~${a.player.id}`, t2y3pe: 1 }, BASE_NOW + 1000)).data;
  assert.equal(distCd.c2o3de, 0);

  // A sees reduced security via 31910 and log via 31905
  const secA = (await callProto(env, a.account, a.player, 31910)).data;
  assert.equal(secA.s2e3curity, 90);
  const logsA = (await callProto(env, a.account, a.player, 31905, { t2y3pe: 1 })).data;
  assert.equal(logsA.i2n3teract_list.length, 1);
  assert.equal(int64Num(logsA.i2n3teract_list[0].p2l3ayer_id), b.player.id);

  // Now A can request help on world channel 3 (and hits cooldown immediately after)
  const helpOk = (await callProto(env, a.account, a.player, 31909, { c2h3annel: 3 })).data;
  assert.equal(helpOk.c2o3de, 1);
  const helpCd = (await callProto(env, a.account, a.player, 31909, { c2h3annel: 3 }, BASE_NOW + 1000)).data;
  assert.equal(helpCd.c2o3de, 0);

  // B assists A after cooldown (+10 -> 100)
  const assistOk = (await callProto(env, b.account, b.player, 31904, { i2d: `0~${a.player.id}`, t2y3pe: 2 }, BASE_NOW + 10000)).data;
  assert.equal(assistOk.c2o3de, 1);
  assert.equal(assistOk.v2a3lue, 10);

  // Cart list includes B and NPCs
  const listA = (await callProto(env, a.account, a.player, 31906)).data;
  assert.ok(listA.l2i3st.some((c) => int64Num(c.p2l3ayer_id) === b.player.id));
  assert.ok(listA.l2i3st.some((c) => c.t2y3pe === 0));

  // Disturb A again before arrival so reward scales to 90% (cfg[3][5]: [91,97]=90%, [71,90]=80%)
  await callProto(env, b.account, b.player, 31904, { i2d: `0~${a.player.id}`, t2y3pe: 1 }, BASE_NOW + 20000);
  // Not arrived yet -> claim fails
  assert.equal((await callProto(env, a.account, a.player, 31908, {}, BASE_NOW + 30000)).data.c2o3de, 0);

  // Advance past 2h arriveTime: B viewing A sees state=2 (effective)
  const afterArrive = BASE_NOW + 3 * 3600 * 1000;
  const bViewA = (await callProto(env, b.account, b.player, 31900, { i2d: `0~${a.player.id}`, s2e3rver_id: 1 }, afterArrive)).data;
  assert.equal(bViewA.s2t3ate, 2);

  // A claims reward (idempotent: second claim fails)
  const coinBefore = getCurrency(coreA, "c2o3in");
  const claim1 = (await callProto(env, a.account, a.player, 31908, {}, afterArrive)).data;
  assert.equal(claim1.c2o3de, 1);
  assert.equal(claim1.s2t3ate, 3);
  assert.ok(getCurrency(coreA, "c2o3in") > coinBefore);
  assert.equal((await callProto(env, a.account, a.player, 31908, {}, afterArrive)).data.c2o3de, 0);

  // Disturb A while A is in state=3 (to verify daily reset does NOT restore stale shared security!)
  await callProto(env, b.account, b.player, 31904, { i2d: `0~${a.player.id}`, t2y3pe: 1 }, afterArrive + 10000);
  assert.equal((await callProto(env, a.account, a.player, 31910, {}, afterArrive + 10000)).data.s2e3curity, 90);

  // Next day reset: state -> 0, security -> 100 (NOT 90!), daily counters restored
  const nextDay = afterArrive + DAY_MS;
  const nextInfo = (await callProto(env, a.account, a.player, 31900, { i2d: "0~0", s2e3rver_id: 1 }, nextDay)).data;
  assert.equal(nextInfo.s2t3ate, 0);
  assert.equal(nextInfo.s2e3curity, 100);
  assert.equal(nextInfo.t2r3ansport_times, 3);

  // Querying nonexistent / deleted player ID falls back safely
  const ghost = (await callProto(env, a.account, a.player, 31900, { i2d: "0~99999999", s2e3rver_id: 1 }, nextDay)).data;
  assert.equal(int64Num(ghost.i2d), a.player.id);
});

test("hilltop challenge, sweep cap, guess uniqueness, like validation, and shop limits", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const { account, player } = makePlayer(env, "u_ht", "HillHero", 65, 500000);
  const { core } = ensureCore(player, realConfig);
  addCurrency(core, "g2o3ld", 5000);
  addBagItem(core, 20211401, 2000, realConfig);
  env.store.savePlayer(player);

  const ladder = (await callProto(env, account, player, 31812)).data;
  assert.ok(ladder.t2o3p_list.length === 3);
  assert.ok(ladder.e2n3emy_list.length >= 3);

  // Invalid targetId with valid rank must NOT fall back to rank!
  const badTarget = (await callProto(env, account, player, 31803, { p2l3ayer_id: "0~99999999", r2a3nk: 1, e2n3emy_name: "" })).data;
  assert.equal(badTarget.c2o3de, 0);

  // Valid challenge emits 31804 push with g2a3in and o2b3jects
  const chal = await callProto(env, account, player, 31803, { p2l3ayer_id: "0~930001", r2a3nk: 1, e2n3emy_name: "" });
  assert.equal(chal.data.c2o3de, 1);
  const push31804 = chal.pushes.find((p) => p.id === 31804);
  assert.ok(push31804, "expected 31804 push");
  assert.ok(push31804.data.g2a3in.length > 0, "31804 push must include g2a3in reward");
  assert.equal(push31804.data.o2b3jects.length, 2, "31804 push must include attacker and defender");

  // Atk log recorded
  const logs = (await callProto(env, account, player, 31802)).data;
  assert.equal(logs.a2t3k_log_list.length, 1);

  // Buy tickets (h4i5ll_top_cfg[1][3] = 50 diamond each)
  const goldBefore = getCurrency(core, "g2o3ld");
  const buyT = (await callProto(env, account, player, 31806, { t2i3mes: 2 })).data;
  assert.equal(buyT.c2o3de, 1);
  assert.equal(buyT.n2u3m, 2);
  assert.equal(getCurrency(core, "g2o3ld"), goldBefore - 100);

  // Sweep uses free times first
  const sweep1 = (await callProto(env, account, player, 31805, { t2i3mes: 5 })).data;
  assert.equal(sweep1.c2o3de, 1);
  assert.equal(sweep1.c2h3allenge_times, 6);
  assert.equal(sweep1.n2u3m, 2);
  assert.ok(sweep1.g2a3in.length > 0);

  // Sweep beyond daily cap (10 + 100 = 110) must fail even with hoarded tickets
  player.state.slg.land.hilltop.challengeTimes = 109;
  player.state.slg.land.hilltop.ticketNum = 20;
  env.store.savePlayer(player);
  const sweepCap = (await callProto(env, account, player, 31805, { t2i3mes: 2 })).data;
  assert.equal(sweepCap.c2o3de, 0);

  // Guess: duplicate slot and duplicate player across slots both rejected
  const g1 = (await callProto(env, account, player, 31807, { t2y3pe: 1, p2l3ayer_id: "0~930001" })).data;
  assert.equal(g1.c2o3de, 1);
  assert.equal((await callProto(env, account, player, 31807, { t2y3pe: 1, p2l3ayer_id: "0~930002" })).data.c2o3de, 0);
  assert.equal((await callProto(env, account, player, 31807, { t2y3pe: 2, p2l3ayer_id: "0~930001" })).data.c2o3de, 0);
  const gInfo = (await callProto(env, account, player, 31801)).data;
  assert.equal(gInfo.s2e3lf_guess.length, 1);

  // Like: fake player rejected, valid top4 player succeeds once, duplicate rejected
  assert.equal((await callProto(env, account, player, 31815, { i2d: "0~99999999" })).data.c2o3de, 0);
  const coin0 = getCurrency(core, "c2o3in");
  assert.equal((await callProto(env, account, player, 31815, { i2d: "0~930001" })).data.c2o3de, 1);
  assert.equal((await callProto(env, account, player, 31815, { i2d: "0~930001" })).data.c2o3de, 0);
  assert.equal(getCurrency(core, "c2o3in"), coin0 + 1000);

  // Shop buy (id=1: loss 20211401 x500, gain 200600801 x1, limit 20)
  const item0 = bagCount(core, 200600801);
  const tok0 = bagCount(core, 20211401);
  const buyS = (await callProto(env, account, player, 31817, { i2d: 1, n2u3m: 2 })).data;
  assert.equal(buyS.c2o3de, 1);
  assert.equal(buyS.n2u3m, 2);
  assert.equal(bagCount(core, 20211401), tok0 - 1000);
  assert.equal(bagCount(core, 200600801), item0 + 2);
  // Over limit rejected
  assert.equal((await callProto(env, account, player, 31817, { i2d: 1, n2u3m: 19 })).data.c2o3de, 0);
  const shopInfo = (await callProto(env, account, player, 31816)).data;
  assert.ok(shopInfo.l2i3st.some((x) => x.i2d === 1 && x.n2u3m === 2));
});

test("holyland token, shop, guess bet guards, like validation, and cross-mode log", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const { account, player } = makePlayer(env, "u_hl", "HolyHero", 65, 250000);
  const { core } = ensureCore(player, realConfig);
  addCurrency(core, "g2o3ld", 20000);
  addCurrency(core, "holy_land_coin", 50000);
  env.store.savePlayer(player);

  // Buy token exp 10 -> 100 exp -> lev 1 (costs 100*10 = 1000 diamond)
  const gold0 = getCurrency(core, "g2o3ld");
  assert.equal((await callProto(env, account, player, 32102, { buy_num: 10 })).data.code, 1);
  assert.equal(getCurrency(core, "g2o3ld"), gold0 - 1000);
  const tk0 = (await callProto(env, account, player, 32100)).data;
  assert.equal(tk0.lev, 1);

  // Claim free tier 1 (duplicate entries in same request + second call idempotent)
  const hlCoin0 = getCurrency(core, "holy_land_coin");
  const clm1 = (await callProto(env, account, player, 32101, {
    grade_rewards: [
      { grade: 0, gift_id: 1 },
      { grade: 0, gift_id: 1 },
      { grade: 1, gift_id: 1 }, // locked paid tier must be skipped
    ],
  })).data;
  assert.equal(clm1.code, 1);
  assert.equal(clm1.grade_rewards.length, 1);
  assert.equal(getCurrency(core, "holy_land_coin"), hlCoin0 + 250);
  assert.equal((await callProto(env, account, player, 32101, { grade_rewards: [{ grade: 0, gift_id: 1 }] })).data.code, 0);

  // Reaching max level blocks further exp purchases
  assert.equal((await callProto(env, account, player, 32102, { buy_num: 90 })).data.code, 1);
  const goldAtCap = getCurrency(core, "g2o3ld");
  assert.equal((await callProto(env, account, player, 32102, { buy_num: 1 })).data.code, 0);
  assert.equal(getCurrency(core, "g2o3ld"), goldAtCap);

  // Shop buy (id=1001, price {38,24000}, limit 1, rank<=128)
  const buyShop = (await callProto(env, account, player, 32106, { id: 1001, num: 1, period: 1 })).data;
  assert.equal(buyShop.code, 1);
  assert.equal(buyShop.num, 1);
  assert.equal(bagCount(core, 30210701), 1);
  assert.equal((await callProto(env, account, player, 32106, { id: 1001, num: 1, period: 1 })).data.code, 0);

  // Guess bet: inspect contenders, bet on first, reject switching to second, reject exceeding coin
  const gInfo = (await callProto(env, account, player, 32114)).data;
  assert.equal(gInfo.list.length, 2);
  const tar1 = gInfo.list[0].player_id;
  const tar2 = gInfo.list[1].player_id;
  assert.equal((await callProto(env, account, player, 32115, { tar_id: tar1, coin: 40 })).data.code, 1);
  assert.equal((await callProto(env, account, player, 32115, { tar_id: tar2, coin: 10 })).data.code, 0);
  assert.equal((await callProto(env, account, player, 32115, { tar_id: tar1, coin: 70 })).data.code, 0);
  const gInfo2 = (await callProto(env, account, player, 32114)).data;
  assert.equal(gInfo2.guess_coin, 60);
  assert.equal(gInfo2.guess_tar_coin, 40);
  assert.equal((await callProto(env, account, player, 32116)).data.list.length, 1);
  assert.ok((await callProto(env, account, player, 32118)).data.object_list.length >= 2);

  // Like: fake player rejected, valid top_list player succeeds once
  const top = (await callProto(env, account, player, 32104)).data.top_list;
  assert.ok(top.length === 3);
  assert.equal((await callProto(env, account, player, 32120, { player_id: "0~99999999" })).data.code, 0);
  assert.equal((await callProto(env, account, player, 32120, { player_id: top[0].player_id })).data.code, 1);
  assert.equal((await callProto(env, account, player, 32120, { player_id: top[0].player_id })).data.code, 0);

  // Cross-mode qualification log has valid stage entries matching real configs
  const qlog = (await callProto(env, account, player, 32121)).data;
  assert.ok(qlog.list.length >= 3);
  const t2 = qlog.list.find((r) => r.p_type === 2);
  const t3 = qlog.list.find((r) => r.p_type === 3);
  assert.ok(realConfig.get("s4t5age_race_cfg")["4"][String(t2.stage)], "p_type=2 stage must exist in s4t5age_race_cfg[4]");
  assert.ok(realConfig.get("a4r5ena_guard_cfg")["2"][String(t3.stage)], "p_type=3 stage must exist in a4r5ena_guard_cfg[2]");
});

test("jxjz full run, exploits closed, battle stats 31714, guild members, and idempotent 31730", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const { account, player } = makePlayer(env, "u_jx", "JxHero", 65, 220000);
  const { core } = ensureCore(player, realConfig);
  addCurrency(core, "g2o3ld", 2000);

  // Seed read-only social guild with a deleted member to confirm fault tolerance
  player.state.social = { guildId: 77, guildName: "测试公会" };
  const socialAcc = env.store.getOrCreateAccount("__xk_social_system__", { system: "__xk_social_system__" });
  socialAcc.xkSocialDb = {
    guilds: {
      77: {
        id: 77,
        name: "测试公会",
        members: [
          { playerId: player.id, post: 100, enterTime: 1700000000, value: 500, dailyValue: 100 },
          { playerId: 88888888, post: 10, enterTime: 1700000000, value: 50, dailyValue: 10 }, // deleted player
        ],
      },
    },
    players: {
      88888888: { name: "已删成员", level: 40, sex: 2, fc: 50000, lastLogout: 1700000100 },
    },
  };
  env.store.saveAccount(socialAcc);
  env.store.savePlayer(player);

  // 31728 reads guild safely including deleted member snapshot
  const membersRes = (await callProto(env, account, player, 31728)).data;
  assert.equal(membersRes.members.length, 2);
  assert.equal(membersRes.members[1].name, "已删成员");

  // Register fails without tickets
  assert.equal((await callProto(env, account, player, 31701)).data.c2o3de, 0);
  addBagItem(core, 20300002, 300, realConfig);
  env.store.savePlayer(player);

  // Register succeeds (deducts 30) and rejects duplicate
  assert.equal((await callProto(env, account, player, 31701)).data.c2o3de, 1);
  assert.equal(bagCount(core, 20300002), 270);
  assert.equal((await callProto(env, account, player, 31701)).data.c2o3de, 0);

  // Starter hero selection: reject hero NOT in pendingHeroChoices
  const sel = (await callProto(env, account, player, 31703, { h2e3ro_turn: 1 })).data;
  assert.equal(sel.c2o3de, 1);
  assert.equal(sel.l2i3st.length, 3);
  const badPick = (await callProto(env, account, player, 31704, { b2a3se_id: 999999 })).data;
  assert.equal(badPick.c2o3de, 0);
  const validPick = (await callProto(env, account, player, 31704, { b2a3se_id: sel.l2i3st[0].b2a3se_id })).data;
  assert.equal(validPick.c2o3de, 1);
  assert.equal(validPick.h2e3ro_list.length, 1);
  const starterUid = validPick.h2e3ro_list[0].i2d;
  assert.ok(starterUid >= 101 && starterUid <= 30000);

  // Cannot sell deployed starter hero
  assert.equal((await callProto(env, account, player, 31724, { h2e3ro_list: [{ i2d: starterUid }] })).data.c2o3de, 0);

  // Pub lock, refresh, upgrade, buy
  const pub0 = (await callProto(env, account, player, 31705)).data;
  assert.equal(pub0.g2o3ods.length, 4);
  const lockedSlot = pub0.g2o3ods[0];
  assert.equal((await callProto(env, account, player, 31709, { p2o3s: lockedSlot.p2o3s, t2y3pe: 1 })).data.c2o3de, 1);
  assert.equal((await callProto(env, account, player, 31706, {}, BASE_NOW + 1000)).data.c2o3de, 1);
  const pub1 = (await callProto(env, account, player, 31705)).data;
  assert.equal(pub1.g2o3ods.find((g) => g.p2o3s === lockedSlot.p2o3s).g2o3ods_id, lockedSlot.g2o3ods_id);
  assert.equal((await callProto(env, account, player, 31707)).data.c2o3de, 1);

  // Buy a hero from pub (give enough money to guarantee buy & check sell)
  player.state.slg.land.jxjz.money = 500;
  env.store.savePlayer(player);
  const buyG = (await callProto(env, account, player, 31708, { g2o3ods_id: pub1.g2o3ods[0].g2o3ods_id })).data;
  assert.equal(buyG.c2o3de, 1);

  // Duplicate pos in 31710 rejected; valid lineup accepted
  const lineup0 = (await callProto(env, account, player, 31702, { p2l3ayer_id: `0~${player.id}` })).data;
  if (lineup0.h2e3ro_list.length >= 2) {
    const h0 = lineup0.h2e3ro_list[0];
    const h1 = lineup0.h2e3ro_list[1];
    assert.equal((await callProto(env, account, player, 31710, {
      p2o3s_list: [{ p2o3s: 1, i2d: h0.i2d }, { p2o3s: 1, i2d: h1.i2d }],
      b2e3ast_list: [],
    })).data.c2o3de, 0);
    // Undeploy h1 and sell h1 cleanly
    assert.equal((await callProto(env, account, player, 31710, {
      p2o3s_list: [{ p2o3s: 1, i2d: h0.i2d }],
      b2e3ast_list: [],
    })).data.c2o3de, 1);
    assert.equal((await callProto(env, account, player, 31724, { h2e3ro_list: [{ i2d: h1.i2d }] })).data.c2o3de, 1);
  }

  // Jiangxing distinct roll, exploit rejected, star upgrade 1 -> 3
  const jxRand1 = (await callProto(env, account, player, 31715, {}, BASE_NOW + 2000)).data.j2x3_rand;
  assert.equal(new Set(jxRand1.map((x) => x.b2a3se_id)).size, 3);
  assert.equal((await callProto(env, account, player, 31716, { j2x3_id: 9999 })).data.c2o3de, 0);
  const chosenJx = jxRand1[0].b2a3se_id;
  const pickJx1 = (await callProto(env, account, player, 31716, { j2x3_id: chosenJx })).data;
  assert.equal(pickJx1.c2o3de, 1);
  assert.equal(pickJx1.j2x3_list.find((x) => x.b2a3se_id === chosenJx).s2t3ar, 1);
  // Seed same jx pending choice to verify +2 star upgrade (1 -> 3)
  player.state.slg.land.jxjz.pendingJxRand = [chosenJx];
  env.store.savePlayer(player);
  const pickJx2 = (await callProto(env, account, player, 31716, { j2x3_id: chosenJx })).data;
  assert.equal(pickJx2.j2x3_list.find((x) => x.b2a3se_id === chosenJx).s2t3ar, 3);

  // Beast distinct roll & exploit rejected
  const bsRand = (await callProto(env, account, player, 31717, {}, BASE_NOW + 3000)).data.b2e3ast_rand;
  assert.equal(new Set(bsRand.map((x) => x.b2a3se_id)).size, 3);
  assert.equal((await callProto(env, account, player, 31718, { b2e3ast_id: 9999 })).data.c2o3de, 0);
  const pickBs = (await callProto(env, account, player, 31718, { b2e3ast_id: bsRand[0].b2a3se_id })).data;
  assert.equal(pickBs.c2o3de, 1);

  // Match pushes 31712; Battle pushes 31714 with populated o2b3jects & p2_3stat
  const match = await callProto(env, account, player, 31711);
  assert.equal(match.data.c2o3de, 1);
  assert.ok(match.pushes.some((p) => p.id === 31712));

  const battle = await callProto(env, account, player, 31713);
  assert.equal(battle.data.c2o3de, 1);
  const res31714 = battle.pushes.find((p) => p.id === 31714)?.data;
  assert.ok(res31714, "expected 31714 push");
  assert.equal(res31714.o2b3jects.length, 2);
  assert.ok(res31714.o2b3jects[0].h2e3ros.length >= 1, "attacker h2e3ros must be populated");
  assert.ok(res31714.o2b3jects[1].h2e3ros.length >= 1, "defender h2e3ros must be populated");
  assert.ok(res31714.p2_3stat.length >= 2, "p2_3stat must be populated");
  assert.equal(res31714.p2_3stat[0].s2t3at.length, 3);

  // Direct 31714 matches persisted battle result
  const direct31714 = (await callProto(env, account, player, 31714)).data;
  assert.equal(direct31714.r2e3play_id, res31714.r2e3play_id);
  assert.equal(direct31714.p2_3stat.length, res31714.p2_3stat.length);

  // Logs recorded
  assert.equal((await callProto(env, account, player, 31720, { t2y3pe: 0 })).data.l2o3g_list.length, 1);

  // Task 1 (daily login, group 101) claimable and idempotent
  const tList = (await callProto(env, account, player, 31722)).data;
  assert.ok(tList.p2r3ogress_list.some((g) => g.g2r3oup === 101 && g.p2r3ogress >= 1));
  assert.equal((await callProto(env, account, player, 31723, { t2a3sk_id: 1 })).data.c2o3de, 1);
  assert.equal((await callProto(env, account, player, 31723, { t2a3sk_id: 1 })).data.c2o3de, 0);

  // Gift list & buy limit enforcement
  const gList = (await callProto(env, account, player, 31726)).data;
  assert.equal(gList.list.length, 2);
  assert.equal((await callProto(env, account, player, 31727, { gift_id: 2 })).data.code, 1);
  assert.equal((await callProto(env, account, player, 31727, { gift_id: 2 })).data.code, 1);
  assert.equal((await callProto(env, account, player, 31727, { gift_id: 2 })).data.code, 0);

  // 31730 rejected while run still active
  assert.equal((await callProto(env, account, player, 31730, { mut_num: 1 })).data.c2o3de, 0);

  // Finish run by fighting until runEnded pushes 31729
  let ended = false;
  for (let i = 0; i < 20 && !ended; i++) {
    const step = await callProto(env, account, player, 31713, {}, BASE_NOW + 10000 + i * 1000);
    if (step.pushes.some((p) => p.id === 31729)) ended = true;
  }
  assert.ok(ended, "run should end within 20 battles");

  // 31730 rejects mut_num > config max (5), accepts 1, rejects repeat (idempotent!)
  assert.equal((await callProto(env, account, player, 31730, { mut_num: 6 })).data.c2o3de, 0);
  const tktBefore = bagCount(core, 20300002);
  const coinBefore = bagCount(core, 20300201);
  assert.equal((await callProto(env, account, player, 31730, { mut_num: 1 })).data.c2o3de, 1);
  assert.equal(bagCount(core, 20300002), tktBefore - 30);
  assert.ok(bagCount(core, 20300201) > coinBefore);
  assert.equal((await callProto(env, account, player, 31730, { mut_num: 1 })).data.c2o3de, 0);

  // Abandon after fresh register marks award settled so 31730 cannot be exploited
  assert.equal((await callProto(env, account, player, 31701)).data.c2o3de, 1);
  assert.equal((await callProto(env, account, player, 31721)).data.c2o3de, 1);
  assert.equal((await callProto(env, account, player, 31730, { mut_num: 1 })).data.c2o3de, 0);

  // Dan reward claim: fails without honour, succeeds and idempotent when honour >= 1000
  player.state.slg.land.jxjz.stageHonour = 0;
  env.store.savePlayer(player);
  assert.equal((await callProto(env, account, player, 31719, { s2t3ep: 12 })).data.c2o3de, 0);
  player.state.slg.land.jxjz.stageHonour = 1200;
  env.store.savePlayer(player);
  assert.equal((await callProto(env, account, player, 31719, { s2t3ep: 12 })).data.c2o3de, 1);
  assert.equal((await callProto(env, account, player, 31719, { s2t3ep: 12 })).data.c2o3de, 0);
});

test("full state persistence across store/dispatcher restart", async (t) => {
  const dir = makeTempDir(t);
  let playerId;
  let accountUid = "u_persist";
  let savedGold;
  let savedGuessCoin;

  {
    const env1 = await openEnv(dir);
    const { account, player } = makePlayer(env1, accountUid, "PersistHero", 65, 250000);
    playerId = player.id;
    const { core } = ensureCore(player, realConfig);
    addCurrency(core, "g2o3ld", 5000);
    addBagItem(core, 20300002, 100, realConfig);
    addBagItem(core, 20211401, 1000, realConfig);
    env1.store.savePlayer(player);

    // Mutate all 4 subsystems
    assert.equal((await callProto(env1, account, player, 31903)).data.c2o3de, 1); // granary
    assert.equal((await callProto(env1, account, player, 31807, { t2y3pe: 1, p2l3ayer_id: "0~930001" })).data.c2o3de, 1); // hilltop guess
    assert.equal((await callProto(env1, account, player, 31815, { i2d: "0~930001" })).data.c2o3de, 1); // hilltop like
    assert.equal((await callProto(env1, account, player, 31817, { i2d: 1, n2u3m: 1 })).data.c2o3de, 1); // hilltop shop
    const gInfo = (await callProto(env1, account, player, 32114)).data;
    assert.equal((await callProto(env1, account, player, 32115, { tar_id: gInfo.list[0].player_id, coin: 25 })).data.code, 1); // holyland bet
    assert.equal((await callProto(env1, account, player, 32102, { buy_num: 10 })).data.code, 1); // holyland exp
    assert.equal((await callProto(env1, account, player, 31701)).data.c2o3de, 1); // jxjz register
    assert.equal((await callProto(env1, account, player, 31723, { t2a3sk_id: 1 })).data.c2o3de, 1); // jxjz task

    savedGold = getCurrency(core, "g2o3ld");
    savedGuessCoin = (await callProto(env1, account, player, 32114)).data.guess_coin;
  }

  // Reopen fresh store & dispatcher on same dataDir
  const env2 = await openEnv(dir);
  const acc2 = env2.store.getAccount(accountUid);
  const p2 = reloadPlayer(env2, playerId);
  assert.ok(acc2 && p2, "account and player must reload from disk");

  const { core: core2 } = ensureCore(p2, realConfig);
  assert.equal(getCurrency(core2, "g2o3ld"), savedGold);

  // Granary persisted
  const gState = (await callProto(env2, acc2, p2, 31900, { i2d: "0~0", s2e3rver_id: 1 })).data;
  assert.equal(gState.s2t3ate, 1);
  assert.equal(gState.t2r3ansport_times, 2);

  // Hilltop persisted
  assert.equal((await callProto(env2, acc2, p2, 31801)).data.s2e3lf_guess.length, 1);
  assert.equal((await callProto(env2, acc2, p2, 31809)).data.l2i3ke.length, 1);
  assert.equal((await callProto(env2, acc2, p2, 31816)).data.l2i3st[0].n2u3m, 1);

  // Holyland persisted
  const hlG = (await callProto(env2, acc2, p2, 32114)).data;
  assert.equal(hlG.guess_coin, savedGuessCoin);
  assert.equal(hlG.guess_tar_coin, 25);
  assert.equal((await callProto(env2, acc2, p2, 32100)).data.lev, 1);

  // Jxjz persisted
  const jx = (await callProto(env2, acc2, p2, 31700)).data;
  assert.equal(jx.r2a3ce, 1);
  const jxT = (await callProto(env2, acc2, p2, 31722)).data;
  assert.ok(jxT.p2r3ogress_list.find((g) => g.g2r3oup === 101).g2a3in_list.some((x) => x.i2d === 1));
});

test("hub live granary pushes, scheduler cart arrival 31900, and simulateBattle-driven hilltop 31804", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  assert.ok(env.scheduler.listJobs().includes("slg-land-tick"), "slg-land-tick job must be registered");

  const a = makePlayer(env, "u_gl_a", "CartOwner", 60, 260000);
  const b = makePlayer(env, "u_gl_b", "Raider", 60, 260000);
  const receivedA = [];
  env.hub.attach({
    sid: "glA",
    account: a.account,
    player: a.player,
    ws: { readyState: 1 },
    send: (rid, payload) => {
      const scFields = protocol.s1toc2.get(rid);
      assert.ok(scFields);
      const decoded = decodeFields(scFields, parseSCFrame(buildSCFrame(rid, encodeFields(scFields, payload))).codec);
      receivedA.push({ id: rid, data: decoded });
    },
  });

  // A starts granary cart (31903), B disturbs A's cart (31904) -> A gets live 31910 + 31905 via hub
  assert.equal((await callProto(env, a.account, a.player, 31903)).data.c2o3de, 1);
  receivedA.length = 0;
  const dist = await callProto(env, b.account, b.player, 31904, {
    i2d: `0~${a.player.id}`,
    s2e3rver_id: 1,
    t2y3pe: 1,
  });
  assert.equal(dist.data.c2o3de, 1);
  assert.ok(receivedA.some((p) => p.id === 31910 && p.data.s2e3curity < 100), "cart owner must receive live 31910 security update");
  assert.ok(receivedA.some((p) => p.id === 31905 && p.data.t2y3pe === 1 && p.data.i2n3teract_list.length === 1), "cart owner must receive live 31905 interact log");

  // Scheduler settles arrived cart and pushes live 31900 with state=2
  receivedA.length = 0;
  const sysAcc = env.store.getAccount("__xk_slg_land_system__");
  const arriveTime = sysAcc.slgLandDb.granary.carts[String(a.player.id)].arriveTime;
  await env.scheduler.runTick((arriveTime + 10) * 1000);
  const arrivedPush = receivedA.find((p) => p.id === 31900);
  assert.ok(arrivedPush && arrivedPush.data.s2t3ate === 2, "cart owner must receive live 31900 state=2 on arrival");

  // Hilltop challenge (31803) drives 31804 via simulateBattle()
  const ht = await callProto(env, a.account, a.player, 31803, { r2a3nk: 1, p2l3ayer_id: "0~930001", e2n3emy_name: "星穹守望" });
  assert.equal(ht.data.c2o3de, 1);
  const p31804 = ht.pushes.find((p) => p.id === 31804);
  assert.ok(p31804, "31803 must push 31804");
  assert.ok(p31804.data.r2o3und_end >= 1, "31804 must have simulated round_end");
  assert.ok(p31804.data.o2b3jects.length === 2 && p31804.data.o2b3jects[0].h2e3ros.length >= 1, "31804 must contain simulated heroes");
  assert.ok(p31804.data.p2_3stat.length >= 2, "31804 must contain simulated unit stats");
});
