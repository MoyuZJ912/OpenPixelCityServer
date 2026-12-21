// Tests for systems/slg/war-a.js (60 protocol IDs)
// Uses real codec frame APIs, real configs, temp dataDir store, and real dispatch.handle.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  USE_KEY,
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
import { ensureCore, bagCount, getCurrency } from "../../src/systems/core/state.js";
import warA from "../../src/systems/slg/war-a.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(HERE, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");
const protocol = loadProtocol(PROTO_PATH);
const realConfig = await loadConfigs(PROJECT_ROOT);

const ALL_IDS = [
  // realmwarctrl.ts (25)
  21500, 21501, 21502, 21503, 21504, 21505, 21506, 21507, 21508, 21509, 21511,
  21521, 21522, 21523, 21524, 21525, 21526, 21527, 21528, 21529, 21530, 21531, 21532, 21533, 21535,
  // fworldctrl.ts (15)
  30201, 30202, 30203, 30204, 30205, 30206, 30207, 30208, 30209, 30210, 30211, 30212, 30213, 30214, 30215,
  // kingwarctrl.ts (20)
  31400, 31401, 31402, 31404, 31405, 31406, 31407, 31408, 31409, 31410,
  31412, 31413, 31415, 31416, 31417, 31418, 31419, 31421, 31422, 31423,
];

const EXPECTED_PARTIALS = new Set([]);

function int64Num(v) {
  if (typeof v === "string" && v.includes("~")) {
    const [hi, lo] = v.split("~").map(Number);
    return hi * 4294967296 + lo;
  }
  return Number(v);
}

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-slg-war-a-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function openEnv(dataDir, config = realConfig) {
  const errors = [];
  const store = createStore({ dataDir, log: () => {} });
  const hub = createSessionHub({ protocol, store, log: () => {} });
  const scheduler = createScheduler({ tickMs: 30000, log: () => {}, ctx: { store, config, protocol, hub } });
  const dispatch = createDispatcher({
    protocol,
    store,
    config,
    hub,
    scheduler,
    log: (m) => errors.push(String(m)),
  });
  await warA.register(dispatch, { protocol, store, config, hub, scheduler, log: () => {} });
  return { store, hub, scheduler, dispatch, errors };
}

function makePlayer(env, uid, name, level = 50, fc = 250000) {
  const account = env.store.getOrCreateAccount(uid, { channel: "local" });
  const player = env.store.createPlayer(uid, { name, sex: 1 });
  player.level = level;
  const { core } = ensureCore(player, realConfig);
  core.f2c = fc;
  env.store.savePlayer(player);
  return { account, player };
}

function makeSession(account, player) {
  const sent = [];
  const session = {
    uid: String(player.uid),
    account,
    player,
    send(rid, payload) {
      const scFields = protocol.s1toc2.get(rid);
      assert.ok(scFields, `missing s1toc2 schema for ${rid}`);
      const encoded = encodeFields(scFields, payload);
      const scFrame = buildSCFrame(rid, encoded, USE_KEY);
      const parsedSc = parseSCFrame(scFrame, USE_KEY);
      assert.ok(parsedSc, `parseSCFrame failed for ${rid}`);
      assert.equal(parsedSc.id, rid);
      const decoded = decodeFields(scFields, parsedSc.codec);
      sent.push({ id: rid, decoded });
    },
  };
  return { session, sent };
}

let seqCounter = 0;

async function callProto(env, player, id, body = {}, opts = {}) {
  const account = env.store.getAccount(player.uid) || { uid: String(player.uid) };
  const csFields = protocol.c1tos2.get(id);
  assert.ok(csFields, `missing c1tos2 schema for ${id}`);
  const csBytes = encodeFields(csFields, body);
  const seq = seqCounter++ & 0xff;
  const csFrame = buildCSFrame(id, csBytes, USE_KEY, seq);
  const parsedCs = parseCSFrame(csFrame, USE_KEY);
  assert.ok(parsedCs, `parseCSFrame failed for ${id}`);
  assert.equal(parsedCs.id, id);
  assert.equal(parsedCs.seq, seq);
  const csDecoded = decodeFields(csFields, parsedCs.payload);

  const { session, sent } = makeSession(account, player);
  await env.dispatch.handle(session, id, csDecoded);

  const st = env.dispatch.stats.get(id);
  assert.equal(st?.errors || 0, 0, `handler ${id} recorded errors: ${env.errors.join("; ")}`);

  const resp = sent.find((m) => m.id === id);
  assert.ok(resp, `handler ${id} produced no reply frame`);
  if (opts.withPushes) {
    return { decoded: resp.decoded, pushes: sent.filter((m) => m.id !== id), all: sent };
  }
  return resp.decoded;
}

test("registers all 60 IDs with honest status and full binary C->S / S->C round-trip", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const { player } = makePlayer(env, "u_roundtrip", "TesterA", 55);

  assert.equal(ALL_IDS.length, 60);
  let implCount = 0;
  let partialCount = 0;
  for (const id of ALL_IDS) {
    assert.ok(env.dispatch.handlers.has(id), `missing handler for ${id}`);
    const meta = env.dispatch.metas.get(id);
    assert.ok(meta, `missing meta for ${id}`);
    assert.equal(meta.path, "systems/slg/war-a.js");
    if (EXPECTED_PARTIALS.has(id)) {
      assert.equal(meta.status, "partial", `expected ${id} to stay partial`);
      partialCount++;
    } else {
      assert.equal(meta.status, "implemented", `expected ${id} to be implemented`);
      implCount++;
    }
  }
  assert.equal(implCount, 60);
  assert.equal(partialCount, 0);

  const sampleBodies = {
    21500: { c2l3ient_flag: 1 },
    21509: { i2d: "0~950001" },
    21511: { r2e3alm: 2 },
    21521: { c2l3ient_flag: 1 },
    21524: { r2o3om: 2 },
    21529: { s2t3age: 3, r2o3om: 2 },
    21531: { t2y3pe: 1, t2a3rget: "0~1" },
    21532: { r2o3om: 1, i2d: "0~950001" },
    30204: { i2n3dex: 1, i2s3_skip: 1 },
    30206: { c2a3mp_type: 2 },
    30209: { i2d: 101 },
    30212: { t2i3mes: 1 },
    30213: { i2s3_skip: 1 },
    30214: { t2i3me: 1700000000 },
    31401: { t2y3pe: 1, p2l3ayer_id: "0~950001" },
    31409: { t2a3r_id: "0~950001", c2o3in: 20 },
  };

  for (const id of ALL_IDS) {
    const res = await callProto(env, player, id, sampleBodies[id] || {});
    assert.ok(res && typeof res === "object", `codec roundtrip failed for ${id}`);
  }

  // Verify parameterized handlers truly read ctx.data (regression for (ctx, req) bug)
  const r21500 = await callProto(env, player, 21500, { c2l3ient_flag: 1 });
  assert.equal(r21500.c2l3ient_flag, 1);
  const r21511 = await callProto(env, player, 21511, { r2e3alm: 2 });
  assert.equal(r21511.r2e3alm, 2);
  const r21521 = await callProto(env, player, 21521, { c2l3ient_flag: 1 });
  assert.equal(r21521.c2l3ient_flag, 1);
  const r21524 = await callProto(env, player, 21524, { r2o3om: 2 });
  assert.equal(r21524.r2o3om, 2);
  const r21529 = await callProto(env, player, 21529, { s2t3age: 3, r2o3om: 2 });
  assert.equal(r21529.s2t3age, 3);
  assert.equal(r21529.r2o3om, 2);
  const r30206 = await callProto(env, player, 30206, { c2a3mp_type: 2 });
  assert.equal(r30206.c2o3de, 1);
  assert.equal(r30206.c2a3mp_type, 2);
  const r30215 = await callProto(env, player, 30215);
  assert.ok(r30215.r2a3nk_list.length > 0);
  assert.ok(int64Num(r30215.r2a3nk_list[0].s2e3lf_fc2) > 0, "30215 s2e3lf_fc2 must be populated");
  assert.equal(env.errors.length, 0, `unexpected dispatch errors: ${env.errors.join("; ")}`);
});

test("realmwar stateful mutations, target validation, prelim idempotency, and worship reward", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const { player } = makePlayer(env, "u_realm", "RealmHero", 60, 260000);

  // Also ensure duplicate / >6 hero positions are deduplicated into 1..6
  const { core } = ensureCore(player, realConfig);
  core.heroes = [
    { i2d: 1, b2a3se_id: 101010, s2t3age: 2, l2e3v: 50, s2t3ar: 5, p2o3s: 9 },
    { i2d: 2, b2a3se_id: 102010, s2t3age: 2, l2e3v: 50, s2t3ar: 5, p2o3s: 9 },
    { i2d: 3, b2a3se_id: 103010, s2t3age: 2, l2e3v: 50, s2t3ar: 5, p2o3s: 6 },
  ];
  env.store.savePlayer(player);

  const st0 = await callProto(env, player, 21501);
  assert.equal(st0.i2s3_sign, 0);
  assert.equal(st0.s2t3age, 0);

  // Before signup, prelim records list is empty (no fabricated record)
  const rec0 = await callProto(env, player, 21504);
  assert.equal(rec0.l2i3st.length, 0);

  const sign1 = await callProto(env, player, 21508);
  assert.equal(sign1.c2o3de, 1);
  const sign2 = await callProto(env, player, 21508);
  assert.equal(sign2.c2o3de, 0);

  const st1 = await callProto(env, player, 21501);
  assert.equal(st1.i2s3_sign, 1);
  assert.equal(st1.s2t3age, 1);

  // Prelim match persists and never double-counts win/point on repeated calls
  const pm1 = await callProto(env, player, 21503);
  const selfBattle = pm1.b2a3ttle.find((b) => int64Num(b.i2d) === player.id);
  assert.ok(selfBattle);
  const posList = selfBattle.h2e3ro.map((h) => h.p2o3s);
  assert.equal(new Set(posList).size, posList.length, "hero p2o3s must be unique");
  assert.ok(posList.every((p) => p >= 1 && p <= 6), "hero p2o3s must be in 1..6");

  const standings1 = await callProto(env, player, 21502);
  assert.ok(standings1.l2i3st.some((r) => int64Num(r.i2d) === player.id));
  assert.equal(standings1.w2i3n + standings1.f2a3il, 1);
  const pm2 = await callProto(env, player, 21503);
  assert.equal(pm2.l2o3op, pm1.l2o3op);
  const standings2 = await callProto(env, player, 21502);
  assert.equal(standings2.w2i3n, standings1.w2i3n);
  assert.equal(standings2.p2o3int, standings1.p2o3int);

  const rec1 = await callProto(env, player, 21504);
  assert.equal(rec1.l2i3st.length, 1);
  assert.equal(rec1.l2i3st[0].loop, pm1.l2o3op);

  // Guess pick validates active match (reject invalid/out-of-match target)
  const gBad = await callProto(env, player, 21509, { i2d: "0~999999" });
  assert.equal(gBad.c2o3de, 0);
  const gZero = await callProto(env, player, 21509, { i2d: "0~0" });
  assert.equal(gZero.c2o3de, 0);
  const guess1 = await callProto(env, player, 21509, { i2d: "0~950001" });
  assert.equal(guess1.c2o3de, 1);
  assert.equal(int64Num(guess1.i2d), 950001);
  const guess2 = await callProto(env, player, 21509, { i2d: "0~950002" });
  assert.equal(guess2.c2o3de, 0);

  const gMatch = await callProto(env, player, 21505);
  assert.equal(int64Num(gMatch.g2u3ess_id), 950001);
  const gHist = await callProto(env, player, 21506);
  assert.equal(gHist.l2i3st[0].i2s3_guess, 1);

  // Pre-guess validation & idempotency
  assert.equal((await callProto(env, player, 21531, { t2y3pe: 0, t2a3rget: "0~1" })).c2o3de, 0);
  assert.equal((await callProto(env, player, 21531, { t2y3pe: 1, t2a3rget: "0~9" })).c2o3de, 0);
  assert.equal((await callProto(env, player, 21531, { t2y3pe: 3, t2a3rget: "0~999999" })).c2o3de, 0);
  const preZone = await callProto(env, player, 21531, { t2y3pe: 1, t2a3rget: "0~2" });
  assert.equal(preZone.c2o3de, 1);
  const pre1 = await callProto(env, player, 21531, { t2y3pe: 3, t2a3rget: "0~950001" });
  assert.equal(pre1.c2o3de, 1);
  const pre2 = await callProto(env, player, 21531, { t2y3pe: 3, t2a3rget: "0~950002" });
  assert.equal(pre2.c2o3de, 0);

  const pool = await callProto(env, player, 21530);
  assert.ok(pool.p2r3e_guess.some((g) => g.t2y3pe === 3 && int64Num(g.t2a3rget) === 950001));
  assert.ok(pool.p2r3e_guess.some((g) => g.t2y3pe === 1 && int64Num(g.t2a3rget) === 2));

  // Peak room guess validates room & fighter in room
  assert.equal((await callProto(env, player, 21532, { r2o3om: 5, i2d: "0~950001" })).c2o3de, 0);
  assert.equal((await callProto(env, player, 21532, { r2o3om: 2, i2d: "0~950001" })).c2o3de, 0);
  const roomGuess1 = await callProto(env, player, 21532, { r2o3om: 2, i2d: "0~950003" });
  assert.equal(roomGuess1.c2o3de, 1);
  const roomGuess2 = await callProto(env, player, 21532, { r2o3om: 2, i2d: "0~950004" });
  assert.equal(roomGuess2.c2o3de, 0);
  const room2 = await callProto(env, player, 21524, { r2o3om: 2 });
  assert.equal(int64Num(room2.g2u3ess_id), 950003);

  // Worship reward idempotency
  const beforeWorship = bagCount(core, 30140404);
  const w1 = await callProto(env, player, 21533);
  assert.equal(w1.c2o3de, 1);
  assert.equal(bagCount(core, 30140404), beforeWorship + 1);
  const w2 = await callProto(env, player, 21533);
  assert.equal(w2.c2o3de, 0);
  assert.equal(bagCount(core, 30140404), beforeWorship + 1);
});

test("fworld battle pushes, ticket bounds, task claim, daily reset, replay, and leaderboard field", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const { player } = makePlayer(env, "u_fworld", "GuardHero", 60, 260000);
  const { core } = ensureCore(player, realConfig);
  core.officer = 999; // invalid officer ID must be sanitized to 0
  env.store.savePlayer(player);

  const initGold = getCurrency(core, "g2o3ld");

  const reg1 = await callProto(env, player, 30202);
  assert.equal(reg1.c2o3de, 1);
  const reg2 = await callProto(env, player, 30202);
  assert.equal(reg2.c2o3de, 0);

  const enemies = await callProto(env, player, 30203);
  assert.ok(enemies.e2n3emy_list.length >= 1);

  // Invalid enemy index and invalid camp type rejected
  assert.equal((await callProto(env, player, 30204, { i2n3dex: 99, i2s3_skip: 1 })).c2o3de, 0);
  assert.equal((await callProto(env, player, 30206, { c2a3mp_type: 99 })).c2o3de, 0);
  assert.equal((await callProto(env, player, 30206, { c2a3mp_type: 0 })).c2o3de, 0);

  // Task 101 before battling must fail
  assert.equal((await callProto(env, player, 30209, { i2d: 101 })).c2o3de, 0);

  // Fight 4 skipped battles -> pushes 30207 only (not 30205)
  for (let i = 0; i < 4; i++) {
    const { decoded, pushes } = await callProto(env, player, 30204, { i2n3dex: 1, i2s3_skip: 1 }, { withPushes: true });
    assert.equal(decoded.c2o3de, 1);
    assert.ok(pushes.some((p) => p.id === 30207), "30204 must push 30207");
    assert.ok(!pushes.some((p) => p.id === 30205), "skip=1 should not push 30205 replay trigger");
  }
  // 5th fight with skip=0 -> pushes both 30207 and 30205
  const nonSkip = await callProto(env, player, 30204, { i2n3dex: 1, i2s3_skip: 0 }, { withPushes: true });
  assert.equal(nonSkip.decoded.c2o3de, 1);
  assert.ok(nonSkip.pushes.some((p) => p.id === 30207));
  assert.ok(nonSkip.pushes.some((p) => p.id === 30205));

  const infoAfter = await callProto(env, player, 30201);
  assert.equal(infoAfter.f2r3ee_count, 0);
  assert.equal(infoAfter.d2a3ily_count, 5);
  assert.equal(infoAfter.s2e3lf_officer, 0, "invalid officer must be sanitized to 0");
  assert.ok(infoAfter.s2e3lf_score > 1000);

  // 6th fight without tickets fails
  assert.equal((await callProto(env, player, 30204, { i2n3dex: 1, i2s3_skip: 1 })).c2o3de, 0);

  // Ticket purchase boundary checks (0, -1, 1000 must fail without silently clamping)
  assert.equal((await callProto(env, player, 30212, { t2i3mes: 0 })).c2o3de, 0);
  assert.equal((await callProto(env, player, 30212, { t2i3mes: -1 })).c2o3de, 0);
  assert.equal((await callProto(env, player, 30212, { t2i3mes: 1000 })).c2o3de, 0);
  assert.equal(getCurrency(core, "g2o3ld"), initGold);

  // Buy 2 tickets (costs 2 * 20 = 40 gold)
  const buy = await callProto(env, player, 30212, { t2i3mes: 2 });
  assert.equal(buy.c2o3de, 1);
  assert.equal(buy.b2u3y_times, 2);
  assert.equal(getCurrency(core, "g2o3ld"), initGold - 40);
  assert.equal(bagCount(core, 20120102), 2);

  // Fight using ticket
  const chTicket = await callProto(env, player, 30204, { i2n3dex: 1, i2s3_skip: 0 });
  assert.equal(chTicket.c2o3de, 1);
  assert.equal(bagCount(core, 20120102), 1);

  // Leaderboard 30215 exposes real s2e3lf_fc2 for self
  const lb = await callProto(env, player, 30215);
  const selfRow = lb.r2a3nk_list.find((r) => int64Num(r.p2l3ayer_id) === player.id);
  assert.ok(selfRow);
  assert.equal(int64Num(selfRow.s2e3lf_fc2), Math.floor(260000 * 0.9));

  // Settlement & replay & logs & notice ack
  const settle = await callProto(env, player, 30207);
  assert.equal(settle.p2a3ck_list.length, 1);
  const logs = await callProto(env, player, 30210);
  assert.ok(logs.l2o3g_list.length >= 6);
  const replayTs = logs.l2o3g_list[0].t2i3me;
  const replay = await callProto(env, player, 30214, { t2i3me: replayTs });
  assert.equal(replay.o2b3ject_list.length, 2);
  assert.equal(replay.p2a3ck_list.length, 1);
  assert.equal((await callProto(env, player, 30211)).c2o3de, 1);
  assert.equal((await callProto(env, player, 30201)).i2s3_notice, 0);

  // Claim task 101 -> {37, 20} (arena_guard_coin2)
  const coinBefore = getCurrency(core, "arena_guard_coin2");
  const t1 = await callProto(env, player, 30209, { i2d: 101 });
  assert.equal(t1.c2o3de, 1);
  assert.equal(getCurrency(core, "arena_guard_coin2"), coinBefore + 20);
  assert.equal((await callProto(env, player, 30209, { i2d: 101 })).c2o3de, 0);

  // Simulate persisted previous day -> daily reset via real dispatch.handle
  player.state.slg.warA.fworld.day = "2020-01-01";
  env.store.savePlayer(player);
  const infoDay2 = await callProto(env, player, 30201);
  assert.equal(infoDay2.d2a3ily_count, 0);
  assert.equal(infoDay2.f2r3ee_count, 5);
  assert.equal(infoDay2.b2u3y_times, 0);
  assert.equal(infoDay2.t2a3sk_list.length, 0);

  // Simulate previous season -> season reset clears registration & preserves oldGrade
  player.state.slg.warA.fworld.grade = 3;
  player.state.slg.warA.fworld.season = "2020-01-06";
  env.store.savePlayer(player);
  const infoNextSeason = await callProto(env, player, 30201);
  assert.equal(infoNextSeason.s2e3lf_state, 0);
  const gradeInfo = await callProto(env, player, 30208);
  assert.equal(gradeInfo.o2l3d_grade, 3);
});

test("kingwar pre-guess, wager pool, cross-player sync, deleted-player safety, and restart persistence", async (t) => {
  const dir = makeTempDir(t);
  const env1 = await openEnv(dir);
  const { player: p1 } = makePlayer(env1, "u_king1", "KingHero", 65, 300000);
  const { player: p2 } = makePlayer(env1, "u_king2", "RivalHero", 55, 120000);
  const { core: core1 } = ensureCore(p1, realConfig);
  const goldBefore = getCurrency(core1, "g2o3ld");
  const coinBefore = getCurrency(core1, "c2o3in");

  // Realmwar sign + worship + fworld signup for both players
  await callProto(env1, p1, 21508);
  await callProto(env1, p1, 21533);
  await callProto(env1, p2, 21508);
  await callProto(env1, p1, 30202);
  await callProto(env1, p2, 30202);

  // Boost p2's fworld score above NPCs so p1's enemy list includes p2
  const sysAcc = env1.store.getAccount("__xk_slg_war_a_system__");
  sysAcc.slgWarADb.fworld.players[String(p2.id)].score = 5000;
  env1.store.saveAccount(sysAcc);
  const p1Enemies = await callProto(env1, p1, 30203);
  const rivalSlot = p1Enemies.e2n3emy_list.find((e) => int64Num(e.i2d) === p2.id);
  assert.ok(rivalSlot, "p2 should appear in p1 enemy list");

  // p1 beats p2 -> p2 receives cross-player score reduction & pending defense log
  const p1Beat = await callProto(env1, p1, 30204, { i2n3dex: rivalSlot.i2n3dex, i2s3_skip: 1 });
  assert.equal(p1Beat.c2o3de, 1);
  await callProto(env1, p1, 30213, { i2s3_skip: 1 });

  // Kingwar rank returns 0 when player is not in fighters
  const kRank = await callProto(env1, p1, 31405);
  assert.equal(kRank.c2u3r_rank, 0);
  assert.equal(kRank.m2a3x_rank, 0);

  // Kingwar pre-guess (validates type 1..4 & fighter, grants {1,100} once per day)
  assert.equal((await callProto(env1, p1, 31401, { t2y3pe: 5, p2l3ayer_id: "0~950001" })).c2o3de, 0);
  assert.equal((await callProto(env1, p1, 31401, { t2y3pe: 1, p2l3ayer_id: "0~999999" })).c2o3de, 0);
  const pg1 = await callProto(env1, p1, 31401, { t2y3pe: 1, p2l3ayer_id: "0~950001" });
  assert.equal(pg1.c2o3de, 1);
  assert.equal(getCurrency(core1, "g2o3ld"), goldBefore + 100);
  assert.equal((await callProto(env1, p1, 31401, { t2y3pe: 1, p2l3ayer_id: "0~950002" })).c2o3de, 0);
  const pg2 = await callProto(env1, p1, 31401, { t2y3pe: 2, p2l3ayer_id: "0~950001" });
  assert.equal(pg2.c2o3de, 1);
  assert.equal(getCurrency(core1, "g2o3ld"), goldBefore + 100, "pre-guess reward only once per day");

  // Kingwar wager: validation, repeated bet does not double-count num
  const g0 = await callProto(env1, p1, 31408);
  assert.equal(g0.g2u3ess_coin, 100);
  assert.equal((await callProto(env1, p1, 31409, { t2a3r_id: "0~999999", c2o3in: 10 })).c2o3de, 0);
  assert.equal((await callProto(env1, p1, 31409, { t2a3r_id: "0~950001", c2o3in: 0 })).c2o3de, 0);
  assert.equal((await callProto(env1, p1, 31409, { t2a3r_id: "0~950001", c2o3in: 25 })).c2o3de, 1);
  assert.equal((await callProto(env1, p1, 31409, { t2a3r_id: "0~950001", c2o3in: 15 })).c2o3de, 1);
  assert.equal((await callProto(env1, p1, 31409, { t2a3r_id: "0~950002", c2o3in: 10 })).c2o3de, 0);
  assert.equal((await callProto(env1, p1, 31409, { t2a3r_id: "0~950001", c2o3in: 999 })).c2o3de, 0);

  const pool1 = await callProto(env1, p1, 31416);
  const f0Pool = pool1.o2b3ject_list.find((x) => int64Num(x.p2l3ayer_id) === 950001);
  assert.equal(f0Pool.t2o3tal_coin, 540);
  assert.equal(f0Pool.n2u3m, 6, "same player wagering twice must increment unique bettor num only once");

  const hist = await callProto(env1, p1, 31413);
  assert.equal(hist.l2i3st.length, 2);
  assert.equal(hist.l2i3st[0].o2b3ject_list.length, 2);

  // Red bag claim (grants {2, 8888} once and increments global count)
  const rb0 = await callProto(env1, p1, 31423);
  const countBefore = rb0.c2o3unt;
  const rb1 = await callProto(env1, p1, 31410);
  assert.equal(rb1.c2o3de, 1);
  assert.equal(getCurrency(core1, "c2o3in"), coinBefore + 8888);
  assert.equal((await callProto(env1, p1, 31410)).c2o3de, 0);

  // Simulate deleted real player injected into realm standings, fworld players, and king fighters
  const { player: ghost } = makePlayer(env1, "u_ghost", "GhostHero", 40, 100000);
  const ghostId = ghost.id;
  await callProto(env1, ghost, 21508);
  await callProto(env1, ghost, 30202);
  const sysAcc2 = env1.store.getAccount("__xk_slg_war_a_system__");
  sysAcc2.slgWarADb.realm.champions["2"] = { id: ghostId, name: "GhostHero", level: 40, fc: 100000, officer: 0, srvId: 1, show: [], isNpc: false };
  sysAcc2.slgWarADb.king.fighters[2] = { id: ghostId, name: "GhostHero", level: 40, fc: 100000, officer: 0, srvId: 1, show: [], likeCount: 1, guessCounts: {}, isNpc: false };
  env1.store.saveAccount(sysAcc2);
  env1.store.deletePlayer(ghostId);

  // All views gracefully survive & prune deleted player
  const r21502Clean = await callProto(env1, p1, 21502);
  assert.ok(!r21502Clean.l2i3st.some((r) => int64Num(r.i2d) === ghostId));
  const r21500Clean = await callProto(env1, p1, 21500, { c2l3ient_flag: 0 });
  assert.ok(!r21500Clean.l2i3st.some((r) => int64Num(r.i2d) === ghostId));
  const r30215Clean = await callProto(env1, p1, 30215);
  assert.ok(!r30215Clean.r2a3nk_list.some((r) => int64Num(r.p2l3ayer_id) === ghostId));
  const r31415Clean = await callProto(env1, p1, 31415);
  assert.ok(!r31415Clean.t2o3p_list.some((r) => int64Num(r.p2l3ayer_id) === ghostId));

  // Simulate server restart: fresh store + dispatcher reading same dataDir
  const env2 = await openEnv(dir);
  const reloaded1 = env2.store.getPlayer(p1.id);
  const reloaded2 = env2.store.getPlayer(p2.id);
  assert.ok(reloaded1 && reloaded2);

  assert.equal((await callProto(env2, reloaded1, 21501)).i2s3_sign, 1);
  assert.equal((await callProto(env2, reloaded1, 21521, { c2l3ient_flag: 0 })).d2o3ne, 1);
  const fwInfo1 = await callProto(env2, reloaded1, 30201);
  assert.equal(fwInfo1.s2e3lf_state, 1);
  assert.equal(fwInfo1.d2a3ily_count, 1);

  // p2 receives persisted cross-player score update & defense log after restart!
  // delta = round(6 + (30 - 6) * 0.65) = 22 -> loss = floor(22 / 2) = 11 -> 5000 - 11 = 4989
  const fwInfo2 = await callProto(env2, reloaded2, 30201);
  assert.equal(fwInfo2.s2e3lf_score, 4989, "p2 score should reflect defense loss after restart");
  const fwLogs2 = await callProto(env2, reloaded2, 30210);
  const defLog = fwLogs2.l2o3g_list.find((l) => int64Num(l.a2t3k_id) === p1.id && int64Num(l.d2e3f_id) === p2.id);
  assert.ok(defLog);
  assert.equal(defLog.d2e3f_score_change, -11);

  const kGuess = await callProto(env2, reloaded1, 31408);
  assert.equal(kGuess.g2u3ess_coin, 60);
  assert.equal(kGuess.g2u3ess_tar_coin, 40);
  const kRb = await callProto(env2, reloaded1, 31423);
  assert.equal(kRb.i2s3_join, 1);
  assert.equal(kRb.c2o3unt, countBefore + 1);
  const kPool = await callProto(env2, reloaded1, 31416);
  const f0Pool2 = kPool.o2b3ject_list.find((x) => int64Num(x.p2l3ayer_id) === 950001);
  assert.equal(f0Pool2.t2o3tal_coin, 540);
  assert.equal(f0Pool2.n2u3m, 6);
  assert.equal(env2.errors.length, 0, `unexpected errors after restart: ${env2.errors.join("; ")}`);
});

test("scheduler advances realmwar/peak/kingwar stages, simulateBattle drives 30207 stats, and hub pushes 30210 live", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  assert.ok(env.scheduler.listJobs().includes("slg-war-a-tick"), "slg-war-a-tick job must be registered");

  const { account: acc1, player: p1 } = makePlayer(env, "u_wa_1", "Attacker", 60, 320000);
  const { account: acc2, player: p2 } = makePlayer(env, "u_wa_2", "Defender", 55, 180000);
  const makeLive = (account, player, sid) => {
    const received = [];
    const session = {
      sid,
      account,
      player,
      ws: { readyState: 1 },
      send: (rid, payload) => {
        const scFields = protocol.s1toc2.get(rid);
        assert.ok(scFields);
        const decoded = decodeFields(scFields, parseSCFrame(buildSCFrame(rid, encodeFields(scFields, payload))).codec);
        received.push({ id: rid, data: decoded });
      },
    };
    env.hub.attach(session);
    return { session, received };
  };
  const live1 = makeLive(acc1, p1, "wa1");
  const live2 = makeLive(acc2, p2, "wa2");

  // Register both players and boost p2 score so p2 appears at index 1 in p1's enemy list
  await callProto(env, p1, 30202);
  await callProto(env, p2, 30202);
  const sysAcc = env.store.getAccount("__xk_slg_war_a_system__");
  sysAcc.slgWarADb.fworld.players[String(p2.id)].score = 9999;
  env.store.saveAccount(sysAcc);
  await callProto(env, p1, 30203);
  live2.received.length = 0;

  const { decoded: atkRes, pushes } = await callProto(env, p1, 30204, { i2n3dex: 1, i2s3_skip: 0 }, { withPushes: true });
  assert.equal(atkRes.c2o3de, 1);
  const settle = pushes.find((p) => p.id === 30207);
  assert.ok(settle, "30204 must push 30207");
  assert.equal(settle.decoded.p2a3ck_list.length, 1);
  const pack = settle.decoded.p2a3ck_list[0];
  assert.ok(pack.r2o3und_end >= 1, "simulateBattle must produce >= 1 round");
  assert.ok(pack.p2_3stat.length >= 2, "simulateBattle must produce per-unit stats");
  assert.ok(pack.p2_3stat.some((u) => int64Num(u.s2t3at[0]?.v) > 0), "stats must include simulated damage dealt");
  assert.ok(live2.received.some((p) => p.id === 30210), "online defender p2 must receive live 30210 defense log push via hub");

  // Force tournament timers due and trigger scheduler tick
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const sysAcc2 = env.store.getAccount("__xk_slg_war_a_system__");
  const prevRealmStage = sysAcc2.slgWarADb.realm.stage;
  const prevPeakStage = sysAcc2.slgWarADb.realm.peakStage;
  const prevKingStatus = sysAcc2.slgWarADb.king.battleStatus;
  sysAcc2.slgWarADb.realm.stageNextAt = nowSec - 10;
  sysAcc2.slgWarADb.realm.peakNextAt = nowSec - 10;
  sysAcc2.slgWarADb.king.battleStatusEndTime = nowSec - 10;
  env.store.saveAccount(sysAcc2);

  live1.received.length = 0;
  live2.received.length = 0;
  await env.scheduler.runTick(nowMs);

  const sysAfter = env.store.getAccount("__xk_slg_war_a_system__");
  assert.notEqual(sysAfter.slgWarADb.realm.stage, prevRealmStage, "realmwar stage must advance automatically");
  assert.notEqual(sysAfter.slgWarADb.realm.peakStage, prevPeakStage, "peak realmwar stage must advance automatically");
  assert.notEqual(sysAfter.slgWarADb.king.battleStatus, prevKingStatus, "kingwar battleStatus must advance automatically");
  assert.ok(live1.received.some((p) => p.id === 21501), "live session must receive 21501 broadcast");
  assert.ok(live1.received.some((p) => p.id === 21523), "live session must receive 21523 broadcast");
  assert.ok(live1.received.some((p) => p.id === 31402), "live session must receive 31402 broadcast");
  assert.ok(live2.received.some((p) => p.id === 21523), "second online session must receive 21523 broadcast");
});
