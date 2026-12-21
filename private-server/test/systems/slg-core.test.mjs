// Tests for systems/slg/core.js (72 protocol IDs: 36 SLG + 36 XKHJ)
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
import { ensureCore, addBagItem, bagCount, getCurrency, addCurrency } from "../../src/systems/core/state.js";
import slgCore from "../../src/systems/slg/core.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(HERE, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");
const protocol = loadProtocol(PROTO_PATH);
const realConfig = await loadConfigs(PROJECT_ROOT);

const SLG_IDS = [
  18300, 18301, 18302, 18303, 18304, 18305, 18306, 18307, 18308, 18309,
  18310, 18311, 18312, 18313, 18314, 18315, 18316, 18317, 18318, 18319,
  18320, 18321, 18322, 18323, 18325, 18326, 18327, 18328, 18330, 18331,
  18332, 18333, 18334, 18335, 18336, 18337,
];

const XKHJ_IDS = [
  18401, 18402, 18404, 18405, 18406, 18407, 18408, 18410, 18411, 18413,
  18414, 18415, 18416, 18417, 18418, 18419, 18421, 18422, 18423, 18424,
  18427, 18428, 18429, 18433, 18435, 18436, 18438, 18439, 18440, 18441,
  18442, 18443, 18444, 18445, 18446, 18447,
];

const ALL_IDS = [...SLG_IDS, ...XKHJ_IDS];
const EXPECTED_PARTIALS = new Set([18428]);

function int64Num(v) {
  if (typeof v === "string" && v.includes("~")) {
    const [hi, lo] = v.split("~").map(Number);
    return hi * 4294967296 + lo;
  }
  return Number(v);
}

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-slg-core-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function openEnv(dataDir, config = realConfig) {
  const store = createStore({ dataDir, log: () => {} });
  const hub = createSessionHub({ protocol, store, log: () => {} });
  const scheduler = createScheduler({ tickMs: 30000, log: () => {}, ctx: { store, config, protocol, hub } });
  const dispatch = createDispatcher({ protocol, store, config, hub, scheduler, log: () => {} });
  const registered = await slgCore.register(dispatch, { protocol, store, config, hub, scheduler, log: () => {} });
  return { store, hub, scheduler, dispatch, registered };
}

function makePlayer(env, uid, name, { level = 50, fc = 250000 } = {}) {
  const account = env.store.getOrCreateAccount(uid, { channel: "local" });
  const player = env.store.createPlayer(uid, { name, sex: 1 });
  player.level = level;
  const { core } = ensureCore(player, realConfig);
  core.f2c = fc;
  addCurrency(core, "g2o3ld", 5000);
  addCurrency(core, "c2o3in", 200000);
  env.store.savePlayer(player);
  return { account, player };
}

/**
 * Full C->S encode/decode -> real dispatcher.invoke -> S->C encode/decode round-trip.
 * Also round-trips every pushed frame captured on session.send.
 */
async function callProto(env, account, player, id, body = {}, nowMs = Date.UTC(2026, 11, 20, 12, 0, 0)) {
  const csFields = protocol.c1tos2.get(id);
  const csBytes = encodeFields(csFields, body);
  const csFrame = buildCSFrame(id, csBytes);
  const parsedCs = parseCSFrame(csFrame);
  assert.ok(parsedCs, `C->S frame decode failed for ${id}`);
  assert.equal(parsedCs.id, id, `C->S id mismatch for ${id}`);
  const decodedCs = decodeFields(csFields, parsedCs.payload);

  const packets = [];
  const session = {
    account,
    player,
    send: (rid, payload) => {
      const scFields = protocol.s1toc2.get(rid);
      assert.ok(scFields, `missing s1toc2 schema for ${rid}`);
      const scBytes = encodeFields(scFields, payload);
      const scFrame = buildSCFrame(rid, scBytes);
      const parsedSc = parseSCFrame(scFrame);
      assert.ok(parsedSc, `S->C frame decode failed for ${rid}`);
      assert.equal(parsedSc.id, rid, `S->C id mismatch for ${rid}`);
      const decodedSc = decodeFields(scFields, parsedSc.codec);
      packets.push({ id: rid, data: decodedSc });
    },
  };

  const origNow = Date.now;
  Date.now = () => nowMs;
  try {
    await env.dispatch.invoke(session, id, decodedCs);
  } finally {
    Date.now = origNow;
  }

  const reply = packets.findLast((p) => p.id === id);
  assert.ok(reply, `handler ${id} did not send reply packet`);
  const pushes = packets.filter((p) => p !== reply);
  return { data: reply.data, pushes, packets };
}

function assertMatchesSchema(fields, value, pathLabel) {
  assert.ok(value && typeof value === "object", `${pathLabel} must be object`);
  for (const f of fields || []) {
    const v = value[f.name];
    const loc = `${pathLabel}.${f.name}`;
    if (f.type === "array") {
      assert.ok(Array.isArray(v), `${loc} must be array`);
      for (let i = 0; i < v.length; i++) {
        assertMatchesSchema(f.fields || [], v[i], `${loc}[${i}]`);
      }
    } else if (f.type === "int64") {
      assert.equal(typeof v, "string", `${loc} int64 must be string "hi~lo"`);
      assert.match(v, /^-?\d+~\d+$/, `${loc} bad int64 string: ${v}`);
    } else if (f.type === "string") {
      assert.equal(typeof v, "string", `${loc} must be string`);
    } else {
      assert.equal(typeof v, "number", `${loc} (${f.type}) must be number`);
      assert.ok(Number.isFinite(v), `${loc} must be finite`);
    }
  }
}

test("registers all 72 IDs with honest status and passes full C->S / S->C codec round-trip", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const { account, player } = makePlayer(env, "u_rt", "RoundTripper");

  assert.equal(ALL_IDS.length, 72);
  assert.equal(env.registered, 72);

  let implCount = 0;
  let partialCount = 0;
  for (const id of ALL_IDS) {
    assert.ok(env.dispatch.handlers.has(id), `missing handler ${id}`);
    const meta = env.dispatch.metas.get(id);
    assert.equal(meta.path, "systems/slg/core.js");
    if (EXPECTED_PARTIALS.has(id)) {
      assert.equal(meta.status, "partial", `expected ${id} to be partial`);
      assert.ok(meta.note.length > 0, `partial ${id} must explain why`);
      partialCount++;
    } else {
      assert.equal(meta.status, "implemented", `expected ${id} to be implemented`);
      implCount++;
    }
  }
  assert.equal(implCount, 71);
  assert.equal(partialCount, 1);

  const sampleBodies = {
    18307: { id: 10 },
    18312: { camp: 1, point_id: 11 },
    18313: { point_id: 11 },
    18314: { camp: 2, point_id: 12, time_type: 1 },
    18315: { camp: 2 },
    18316: { camp: 2 },
    18317: { camp: 2 },
    18318: { camp: 2, mass_id: "0~100001", mass_camp: 2 },
    18320: { camp: 1, point_id: 12 },
    18325: { id: 1 },
    18326: { mass_id: "0~100001", mass_camp: 2 },
    18328: { id: 11, remark: "主力集结" },
    18331: { id: 101 },
    18333: { from: 1 },
    18336: { status: 1 },
    18337: { status: 1 },
    18404: { layer: 1, use_item: 0 },
    18407: { pos: 1, event_id: 1 },
    18408: { event_id: 1, action: 0, ext_arg: 0, trial_list: [], ds_list: [] },
    18410: { items: [{ base_id: 20300406, num: 1 }] },
    18413: { pos: 1 },
    18415: { player_id: "0~100001", event_id: 1, is_skip: 1, trial_list: [], ds_list: [] },
    18416: { num: 1 },
    18419: { player_id: "0~100001", id: 1, from: 1 },
    18422: { task_id: 1101 },
    18424: { gift_id: 11101 },
    18427: { num: 1 },
    18429: { gift_id: 1 },
    18435: { id: 101 },
    18436: { list: [{ pos: 1, id: 1 }], trial_list: [], ds_list: [] },
    18439: { id: 111 },
    18440: { id: 1, buff_id: 1011 },
    18442: { pos: 1, id: 0 },
    18443: { pos_list: [] },
    18445: { item_list: [] },
    18447: { item_bid: 20300450 },
  };

  for (const id of ALL_IDS) {
    const res = await callProto(env, account, player, id, sampleBodies[id] || {});
    assertMatchesSchema(protocol.s1toc2.get(id), res.data, `S2C(${id})`);
  }
});

test("SLG 18300 validation, 18301 holys, combat, march/arrival, home-city guard, skills, remarks, tasks, and daily settlement", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const { account, player } = makePlayer(env, "u_slg1", "Commander", { fc: 400000 });
  const day1 = Date.UTC(2026, 11, 20, 12, 0, 0);

  // 18300 rejects missing player cleanly
  const badRes = await callProto(env, account, null, 18300, {}, day1);
  assert.equal(badRes.data.code, 0);

  const okRes = await callProto(env, account, player, 18300, {}, day1);
  assert.equal(okRes.data.code, 1);

  const info0 = await callProto(env, account, player, 18301, {}, day1);
  const realm = info0.data.realm;
  assert.ok(realm >= 1 && realm <= 3);
  assert.ok(info0.data.holys.length >= 1, "holys should be computed from owned realm points");
  assert.equal(info0.data.energy_core, 30);

  // Enter scene pushes 18302, 18304, 18327
  const enter = await callProto(env, account, player, 18321, {}, day1);
  assert.ok(enter.pushes.some((p) => p.id === 18302));
  assert.ok(enter.pushes.some((p) => p.id === 18304));
  assert.ok(enter.pushes.some((p) => p.id === 18327));

  // Protect enemy home city (type=0)
  const enemyRealm = (realm % 3) + 1;
  const enemyHome = enemyRealm * 10;
  const homeAtk = await callProto(env, account, player, 18312, { camp: 1, point_id: enemyHome }, day1);
  assert.equal(homeAtk.data.code, 0);

  // Attack neutral/enemy level-1 point (not in own realm)
  const targetPoint = enemyHome + 1;
  const atk = await callProto(env, account, player, 18312, { camp: 1, point_id: targetPoint }, day1);
  assert.equal(atk.data.code, 1);
  assert.ok(atk.pushes.some((p) => p.id === 18302));
  assert.ok(atk.pushes.some((p) => p.id === 18303));
  assert.ok(atk.pushes.some((p) => p.id === 18306));

  // Team is marching (move_list non-empty in 18306) and arrives after ETA
  const mvBefore = await callProto(env, account, player, 18306, {}, day1 + 1000);
  assert.ok(mvBefore.data.list.some((x) => int64Num(x.player_id) === player.id && x.camp === 1 && x.move_list.length > 0));
  const mvAfter = await callProto(env, account, player, 18306, {}, day1 + 310_000);
  assert.equal(mvAfter.data.list.filter((x) => int64Num(x.player_id) === player.id && x.camp === 1).length, 0);

  // Point now owned by player -> verify detail & garrison
  const dtl = await callProto(env, account, player, 18307, { id: targetPoint }, day1 + 310_000);
  assert.equal(dtl.data.realm, realm);
  assert.equal(int64Num(dtl.data.owner_id), player.id);
  const garr = await callProto(env, account, player, 18313, { point_id: targetPoint }, day1 + 310_000);
  assert.equal(garr.data.list.length, 1);

  // Upgrade skill 1 -> shieldMax increases by +10%
  const tBefore = await callProto(env, account, player, 18303, {}, day1 + 310_000);
  const sMaxBefore = int64Num(tBefore.data.list[0].shield_max);
  const sk1 = await callProto(env, account, player, 18325, { id: 1 }, day1 + 310_000);
  assert.equal(sk1.data.code, 1);
  assert.equal(sk1.data.skills.find((s) => s.id === 1)?.level, 1);
  const tAfter = await callProto(env, account, player, 18303, {}, day1 + 310_000);
  const sMaxAfter = int64Num(tAfter.data.list[0].shield_max);
  assert.ok(sMaxAfter > sMaxBefore, `expected shieldMax ${sMaxAfter} > ${sMaxBefore}`);

  // Task 102 (occupy lv1) & 104 (upgrade skill) are claimable & idempotent
  const { core } = ensureCore(player, realConfig);
  const zBefore = getCurrency(core, "z2h3uan_book_coin");
  const cl1 = await callProto(env, account, player, 18331, { id: 102 }, day1 + 310_000);
  assert.equal(cl1.data.code, 1);
  assert.equal(getCurrency(core, "z2h3uan_book_coin"), zBefore + 100);
  const cl1Dup = await callProto(env, account, player, 18331, { id: 102 }, day1 + 310_000);
  assert.equal(cl1Dup.data.code, 0);
  assert.equal(getCurrency(core, "z2h3uan_book_coin"), zBefore + 100);

  // Set remark, verify 18327 push, clear remark
  const rem1 = await callProto(env, account, player, 18328, { id: targetPoint, remark: "先头阵地" }, day1 + 310_000);
  assert.equal(rem1.data.code, 1);
  assert.ok(rem1.pushes.some((p) => p.id === 18327 && p.data.point_list.some((x) => x.id === targetPoint && x.remark === "先头阵地")));
  const remClr = await callProto(env, account, player, 18328, { id: targetPoint, remark: "" }, day1 + 310_000);
  assert.equal(remClr.data.code, 1);
  const remList = await callProto(env, account, player, 18327, {}, day1 + 310_000);
  assert.ok(!remList.data.point_list.some((x) => x.id === targetPoint));

  // Daily settlement reward granted exactly once per day
  const zPreSettle = getCurrency(core, "z2h3uan_book_coin");
  const s1 = await callProto(env, account, player, 18334, {}, day1 + 310_000);
  const rwdAmt = s1.data.reward[0].num;
  assert.ok(rwdAmt >= 50);
  assert.equal(getCurrency(core, "z2h3uan_book_coin"), zPreSettle + rwdAmt);
  await callProto(env, account, player, 18334, {}, day1 + 311_000);
  assert.equal(getCurrency(core, "z2h3uan_book_coin"), zPreSettle + rwdAmt);

  // Reports & exit scene (18305 tracks departed teams)
  const repPersonal = await callProto(env, account, player, 18333, { from: 2 }, day1 + 311_000);
  assert.ok(repPersonal.data.list.length >= 1);
  const exit = await callProto(env, account, player, 18322, {}, day1 + 311_000);
  assert.ok(exit.pushes.some((p) => p.id === 18305 && p.data.list.length >= 3));
  const rm = await callProto(env, account, player, 18305, {}, day1 + 312_000);
  assert.ok(rm.data.list.some((x) => int64Num(x.player_id) === player.id));
});

test("SLG multi-player rally lifecycle, MVP independent sorting, realm report filtering, and deleted-player safety", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const day1 = Date.UTC(2026, 11, 20, 12, 0, 0);

  // Create players until we have two in the same realm and one in another realm
  const created = [];
  for (let i = 0; i < 6; i++) {
    created.push(makePlayer(env, `u_mp_${i}`, `P${i}`, { fc: 100000 + i * 50000 }));
  }
  const byRealm = { 1: [], 2: [], 3: [] };
  for (const c of created) {
    const info = await callProto(env, c.account, c.player, 18301, {}, day1);
    byRealm[info.data.realm].push(c);
  }
  const sameRealm = Object.values(byRealm).find((arr) => arr.length >= 2);
  const leader = sameRealm[0];
  const ally = sameRealm[1];
  const enemy = created.find((c) => !sameRealm.includes(c));
  const enemyRealm = (await callProto(env, enemy.account, enemy.player, 18301, {}, day1)).data.realm;
  const leaderRealm = (await callProto(env, leader.account, leader.player, 18301, {}, day1)).data.realm;

  // Pick a target point in a third realm so neither leader nor enemy owns it initially
  const targetPoint = enemyRealm * 10 + 2;

  // Leader starts rally (18314), pushes 18323 & 18332
  const rStart = await callProto(env, leader.account, leader.player, 18314, { camp: 1, point_id: targetPoint, time_type: 1 }, day1);
  assert.equal(rStart.data.code, 1);
  assert.ok(rStart.pushes.some((p) => p.id === 18323));
  assert.ok(rStart.pushes.some((p) => p.id === 18332));

  // Query detail using int64 "hi~lo" format
  const leaderId64 = `0~${leader.player.id}`;
  const dtl = await callProto(env, leader.account, leader.player, 18326, { mass_id: leaderId64, mass_camp: 1 }, day1);
  assert.equal(dtl.data.list.length, 1);

  // Enemy cannot join
  const badJoin = await callProto(env, enemy.account, enemy.player, 18318, { camp: 1, mass_id: leaderId64, mass_camp: 1 }, day1);
  assert.equal(badJoin.data.code, 0);

  // Ally joins, duplicate join rejected, leaves, rejoins
  const j1 = await callProto(env, ally.account, ally.player, 18318, { camp: 1, mass_id: leaderId64, mass_camp: 1 }, day1);
  assert.equal(j1.data.code, 1);
  const jDup = await callProto(env, ally.account, ally.player, 18318, { camp: 1, mass_id: leaderId64, mass_camp: 1 }, day1);
  assert.equal(jDup.data.code, 0);
  const lv = await callProto(env, ally.account, ally.player, 18317, { camp: 1 }, day1);
  assert.equal(lv.data.code, 1);
  const j2 = await callProto(env, ally.account, ally.player, 18318, { camp: 1, mass_id: leaderId64, mass_camp: 1 }, day1);
  assert.equal(j2.data.code, 1);

  // Upgrade skill 2 updates active mass maxTeamNum
  const sk2 = await callProto(env, leader.account, leader.player, 18325, { id: 2 }, day1);
  assert.equal(sk2.data.code, 1);
  const dtl2 = await callProto(env, leader.account, leader.player, 18326, { mass_id: leaderId64, mass_camp: 1 }, day1);
  assert.equal(dtl2.data.max_num, 6);

  // Launch rally (18315) resolves combat and resets BOTH leader & ally teams
  const launch = await callProto(env, leader.account, leader.player, 18315, { camp: 1 }, day1);
  assert.equal(launch.data.code, 1);
  assert.ok(launch.pushes.some((p) => p.id === 18305));
  const reloadedAlly = env.store.getPlayer(ally.player.id);
  assert.equal(reloadedAlly.state.slg.core.slg.teams[1].massStatus, 0);

  // MVP (18310): give ally higher FC than leader, sync ally index, leader higher score than ally
  const { core: allyCore } = ensureCore(reloadedAlly, realConfig);
  allyCore.f2c = 9999999;
  env.store.savePlayer(reloadedAlly);
  await callProto(env, ally.account, reloadedAlly, 18301, {}, day1);
  const mvp = await callProto(env, leader.account, leader.player, 18310, {}, day1);
  const mvpScore = mvp.data.list.find((x) => x.type === 1);
  const mvpFc = mvp.data.list.find((x) => x.type === 3);
  assert.equal(int64Num(mvpScore.player_id), leader.player.id);
  assert.equal(int64Num(mvpFc.player_id), ally.player.id);

  // Third realm player doesn't see unrelated camp report (leader attacked enemyRealm point)
  const thirdRealm = [1, 2, 3].find((r) => r !== leaderRealm && r !== enemyRealm);
  const thirdPlayer = byRealm[thirdRealm][0];
  const repLeader = await callProto(env, leader.account, leader.player, 18333, { from: 1 }, day1);
  const repThird = await callProto(env, thirdPlayer.account, thirdPlayer.player, 18333, { from: 1 }, day1);
  assert.ok(repLeader.data.list.length >= 1);
  assert.equal(repThird.data.list.length, 0);

  // Leader starts another rally, then is deleted -> 18309/18310/18311/18319/18323 cleanly filter them out
  await callProto(env, leader.account, leader.player, 18314, { camp: 2, point_id: targetPoint, time_type: 1 }, day1);
  env.store.deletePlayer(leader.player.id);
  const massesAfterDel = await callProto(env, ally.account, reloadedAlly, 18319, {}, day1);
  assert.ok(!massesAfterDel.data.list.some((m) => int64Num(m.player_id) === leader.player.id));
  const rankAfterDel = await callProto(env, ally.account, reloadedAlly, 18309, {}, day1);
  assert.ok(!rankAfterDel.data.rank_list.some((r) => int64Num(r.player_id) === leader.player.id));
  const mvpAfterDel = await callProto(env, ally.account, reloadedAlly, 18310, {}, day1);
  assert.ok(!mvpAfterDel.data.list.some((r) => int64Num(r.player_id) === leader.player.id));
  const membersAfterDel = await callProto(env, ally.account, reloadedAlly, 18311, {}, day1);
  assert.ok(!membersAfterDel.data.members.some((m) => int64Num(m.player_id) === leader.player.id));
});

test("XKHJ explore, mark/aid cross-player isolation & idempotency, atomic box open, buff/merchant, talent, crucible, and equips", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const day1 = Date.UTC(2026, 11, 20, 12, 0, 0);

  const a = makePlayer(env, "u_xk_a", "Alice", { fc: 500000 });
  const b = makePlayer(env, "u_xk_b", "Bob", { fc: 500000 });
  const c = makePlayer(env, "u_xk_c", "Carol", { fc: 500000 });

  // Enter layer 1; layer 2 locked initially; invalid layer rejected
  assert.equal((await callProto(env, a.account, a.player, 18404, { layer: 99, use_item: 0 }, day1)).data.code, 0);
  assert.equal((await callProto(env, a.account, a.player, 18404, { layer: 2, use_item: 0 }, day1)).data.code, 0);
  assert.equal((await callProto(env, a.account, a.player, 18404, { layer: 1, use_item: 0 }, day1)).data.code, 1);

  // Explore until we encounter a monster event, mark it on Alice slot 1 (event_id will be small)
  let markedEventId = 0;
  for (let round = 0; round < 12; round++) {
    const exp = await callProto(env, a.account, a.player, 18405, {}, day1);
    assert.equal(exp.data.code, 1);
    // Calling 18405 again while select_list exists is idempotent (same options, no extra energy spend)
    const expDup = await callProto(env, a.account, a.player, 18405, {}, day1);
    assert.deepEqual(expDup.data.select_list, exp.data.select_list);
    const monChoice = exp.data.select_list.find((s) => [111, 112, 113].includes(s.id));
    const pick = monChoice || exp.data.select_list[0];
    assert.equal((await callProto(env, a.account, a.player, 18439, { id: pick.id }, day1)).data.code, 1);
    const st = await callProto(env, a.account, a.player, 18402, {}, day1);
    const ev = st.data.event_list[0];
    if (monChoice && [1, 2, 3, 4].includes(ev.type)) {
      markedEventId = ev.id;
      const mk = await callProto(env, a.account, a.player, 18407, { pos: 1, event_id: ev.id }, day1);
      assert.equal(mk.data.code, 1);
      break;
    }
    if (ev.type === 8) {
      // Buff event: unoffered buff rejected, offered buff accepted
      const badBuff = await callProto(env, a.account, a.player, 18440, { id: ev.id, buff_id: 999999 }, day1);
      assert.equal(badBuff.data.code, 0);
      const offered = st.data.select_buff[0].buff_id;
      const goodBuff = await callProto(env, a.account, a.player, 18440, { id: ev.id, buff_id: offered }, day1);
      assert.equal(goodBuff.data.code, 1);
    } else if (ev.type === 7) {
      // Merchant: buy first offer, verify sold-out / leave clears shopList
      const offer = st.data.shop_list[0];
      await callProto(env, a.account, a.player, 18424, { gift_id: offer.gift_id }, day1);
      const lv = await callProto(env, a.account, a.player, 18408, { event_id: ev.id, action: 1, ext_arg: 0, trial_list: [], ds_list: [] }, day1);
      assert.equal(lv.data.code, 1);
      const stAfter = await callProto(env, a.account, a.player, 18402, {}, day1);
      assert.equal(stAfter.data.shop_list.length, 0);
    } else {
      assert.equal((await callProto(env, a.account, a.player, 18408, { event_id: ev.id, action: 1, ext_arg: 0, trial_list: [], ds_list: [] }, day1)).data.code, 1);
    }
  }
  assert.ok(markedEventId > 0, "Alice should have marked a monster");

  // Bob marks a monster with the EXACT SAME local eventId so we prove no cross-player slot collision!
  await callProto(env, b.account, b.player, 18404, { layer: 1, use_item: 0 }, day1);
  let bobMarked = false;
  for (let round = 0; round < 12; round++) {
    const expB = await callProto(env, b.account, b.player, 18405, {}, day1);
    const monB = expB.data.select_list.find((s) => [111, 112, 113].includes(s.id));
    if (monB) {
      b.player.state.slg.core.xkhj.eventSeq = markedEventId;
      await callProto(env, b.account, b.player, 18439, { id: monB.id }, day1);
      const stB = await callProto(env, b.account, b.player, 18402, {}, day1);
      const evB = stB.data.event_list[0];
      assert.equal(evB.id, markedEventId);
      assert.equal((await callProto(env, b.account, b.player, 18407, { pos: 1, event_id: evB.id }, day1)).data.code, 1);
      bobMarked = true;
      break;
    }
    const pickB = expB.data.select_list[0];
    await callProto(env, b.account, b.player, 18439, { id: pickB.id }, day1);
    const stB = await callProto(env, b.account, b.player, 18402, {}, day1);
    await callProto(env, b.account, b.player, 18408, { event_id: stB.data.event_list[0].id, action: 0, ext_arg: 0, trial_list: [], ds_list: [] }, day1);
  }
  assert.ok(bobMarked, "Bob must have marked a monster with matching eventId");
  const bobSignsBefore = (await callProto(env, b.account, b.player, 18406, {}, day1)).data.list[0];
  assert.equal(bobSignsBefore.id, markedEventId);
  assert.equal(bobSignsBefore.status, 0);
  const { core: bobCore } = ensureCore(b.player, realConfig);
  const badgeBeforeAid = bagCount(bobCore, 20300401);
  const bobEnergyBeforeAid = b.player.state.slg.core.xkhj.energy;
  const bobAidBefore = b.player.state.slg.core.xkhj.leftAidCount;

  // Bob helps kill Alice's monster via 18415 (uses leftAidCount, NOT energy; no double-reward; no Bob slot collision!)
  const help = await callProto(env, b.account, b.player, 18415, { player_id: `0~${a.player.id}`, event_id: markedEventId, is_skip: 1, trial_list: [], ds_list: [] }, day1);
  assert.equal(help.data.code, 1);
  assert.equal(b.player.state.slg.core.xkhj.leftAidCount, bobAidBefore - 1);
  assert.equal(b.player.state.slg.core.xkhj.energy, bobEnergyBeforeAid);
  assert.equal(bagCount(bobCore, 20300401), badgeBeforeAid, "18415 must not double-grant reward before 18419");
  const bobSignsAfter = (await callProto(env, b.account, b.player, 18406, {}, day1)).data.list[0];
  assert.equal(bobSignsAfter.status, 0, "Bob's own sign slot with same eventId must remain undefeated");

  // Bob attacks Bob's OWN marked monster via 18415 (uses energy, NOT leftAidCount!)
  const aidCountBeforeSelf = b.player.state.slg.core.xkhj.leftAidCount;
  const energyBeforeSelf = b.player.state.slg.core.xkhj.energy;
  const selfHit = await callProto(env, b.account, b.player, 18415, { player_id: `0~${b.player.id}`, event_id: markedEventId, is_skip: 1, trial_list: [], ds_list: [] }, day1);
  assert.equal(selfHit.data.code, 1);
  assert.equal(b.player.state.slg.core.xkhj.leftAidCount, aidCountBeforeSelf);
  assert.equal(b.player.state.slg.core.xkhj.energy, energyBeforeSelf - 1);
  const bobSignsKilled = (await callProto(env, b.account, b.player, 18406, {}, day1)).data.list[0];
  assert.equal(bobSignsKilled.status, 1);

  // Bob claims army aid reward via 18419 once; duplicate fails; Carol still sees is_reward=0!
  const claimB1 = await callProto(env, b.account, b.player, 18419, { player_id: `0~${a.player.id}`, id: markedEventId, from: 1 }, day1);
  assert.equal(claimB1.data.code, 1);
  const claimB2 = await callProto(env, b.account, b.player, 18419, { player_id: `0~${a.player.id}`, id: markedEventId, from: 1 }, day1);
  assert.equal(claimB2.data.code, 0);
  const aidListB = await callProto(env, b.account, b.player, 18414, {}, day1);
  const aidListC = await callProto(env, c.account, c.player, 18414, {}, day1);
  const recB = aidListB.data.his_list.find((x) => int64Num(x.player_id) === a.player.id && x.id === markedEventId);
  const recC = aidListC.data.his_list.find((x) => int64Num(x.player_id) === a.player.id && x.id === markedEventId);
  assert.equal(recB.is_reward, 1);
  assert.equal(recC.is_reward, 0);

  // Alice syncs own signs (18406), claims once via 18413, cannot double-claim via 18413 or 18419
  const aSigns = await callProto(env, a.account, a.player, 18406, {}, day1);
  assert.equal(aSigns.data.list[0].status, 1);
  assert.equal((await callProto(env, a.account, a.player, 18413, { pos: 1 }, day1)).data.code, 1);
  assert.equal((await callProto(env, a.account, a.player, 18413, { pos: 1 }, day1)).data.code, 0);
  assert.equal((await callProto(env, a.account, a.player, 18419, { player_id: `0~${a.player.id}`, id: markedEventId, from: 1 }, day1)).data.code, 0);

  // Deleting Bob removes Bob's monsters from Carol's 18414 and rejects 18415 cleanly
  env.store.deletePlayer(b.player.id);
  const aidAfterDel = await callProto(env, c.account, c.player, 18414, {}, day1);
  assert.ok(!aidAfterDel.data.his_list.some((x) => int64Num(x.player_id) === b.player.id));
  assert.ok(!aidAfterDel.data.list.some((x) => int64Num(x.player_id) === b.player.id));
  assert.equal((await callProto(env, c.account, c.player, 18415, { player_id: `0~${b.player.id}`, event_id: markedEventId, is_skip: 1, trial_list: [], ds_list: [] }, day1)).data.code, 0);

  // Atomic multi-box open: give silver box + silver key + gold box (NO gold key) -> batch must fail with zero mutation!
  const { core: aCore } = ensureCore(a.player, realConfig);
  addBagItem(aCore, 20300406, 1, realConfig);
  addBagItem(aCore, 20300403, 1, realConfig);
  addBagItem(aCore, 20300407, 1, realConfig);
  env.store.savePlayer(a.player);
  const atomicFail = await callProto(env, a.account, a.player, 18410, {
    items: [{ base_id: 20300406, num: 1 }, { base_id: 20300407, num: 1 }],
  }, day1);
  assert.equal(atomicFail.data.code, 0);
  assert.equal(bagCount(aCore, 20300406), 1);
  assert.equal(bagCount(aCore, 20300403), 1);
  // Single valid box open succeeds
  const boxOk = await callProto(env, a.account, a.player, 18410, {
    items: [{ base_id: 20300406, num: 1 }],
  }, day1);
  assert.equal(boxOk.data.code, 1);
  assert.equal(bagCount(aCore, 20300406), 0);
  assert.equal(bagCount(aCore, 20300403), 0);

  // 18416 & 18427 reject num=0
  assert.equal((await callProto(env, a.account, a.player, 18416, { num: 0 }, day1)).data.code, 0);
  assert.equal((await callProto(env, a.account, a.player, 18427, { num: 0 }, day1)).data.code, 0);

  // Tasks: 1101 daily login claim idempotency + 1201 syncs from core daily active
  aCore.tasks.activity.active = 100;
  env.store.savePlayer(a.player);
  const tList = await callProto(env, a.account, a.player, 18421, {}, day1);
  assert.equal(tList.data.task_list.find((x) => x.id === 1101)?.status, 1);
  assert.equal(tList.data.task_list.find((x) => x.id === 1201)?.status, 1);
  assert.equal((await callProto(env, a.account, a.player, 18422, { task_id: 1101 }, day1)).data.code, 1);
  assert.equal((await callProto(env, a.account, a.player, 18422, { task_id: 1101 }, day1)).data.code, 0);
  const tPush = await callProto(env, a.account, a.player, 18423, {}, day1);
  assert.ok(tPush.pushes.some((p) => p.id === 18421));

  // Talent tree: row 2 locked before row 1; upgrade row 1 (101); reset returns totalTalent
  assert.equal((await callProto(env, a.account, a.player, 18435, { id: 201 }, day1)).data.code, 0);
  assert.equal((await callProto(env, a.account, a.player, 18435, { id: 101 }, day1)).data.code, 1);
  const totalTalent = a.player.state.slg.core.xkhj.totalTalent;
  const reset = await callProto(env, a.account, a.player, 18438, {}, day1);
  assert.equal(reset.data.left_talent, totalTalent);

  // Crucible forge: bag-full guard before ore spend, valid forge creates equip, wear/unequip/melt
  addBagItem(aCore, 20300450, 20, realConfig);
  const oreBeforeForge = bagCount(aCore, 20300450);
  const savedCap = aCore.bag.capacity;
  aCore.bag.capacity = aCore.bag.items.length;
  env.store.savePlayer(a.player);
  assert.equal((await callProto(env, a.account, a.player, 18447, { item_bid: 20300450 }, day1)).data.code, 0);
  assert.equal(bagCount(aCore, 20300450), oreBeforeForge);
  aCore.bag.capacity = savedCap;
  env.store.savePlayer(a.player);
  assert.equal((await callProto(env, a.account, a.player, 18447, { item_bid: 20300450 }, day1)).data.code, 1);
  assert.equal(bagCount(aCore, 20300450), oreBeforeForge - 10);

  // Wear forged equip, unequip blocked when bag full (no lost item!), melt duplicate UID idempotency
  const eqItem = aCore.bag.items.find((it) => String(it.b2a3se_id).startsWith("33"));
  assert.ok(eqItem);
  const slotPos = realConfig.get("i4t5em_cfg").g2o3odsData[String(eqItem.b2a3se_id)].s2u3bclass;
  const wear = await callProto(env, a.account, a.player, 18442, { pos: slotPos, id: eqItem.i2d }, day1);
  assert.equal(wear.data.code, 1);
  aCore.bag.capacity = aCore.bag.items.length;
  env.store.savePlayer(a.player);
  assert.equal((await callProto(env, a.account, a.player, 18442, { pos: slotPos, id: 0 }, day1)).data.code, 0);
  assert.equal((await callProto(env, a.account, a.player, 18444, {}, day1)).data.code, 0);
  aCore.bag.capacity = savedCap;
  env.store.savePlayer(a.player);
  assert.equal((await callProto(env, a.account, a.player, 18444, {}, day1)).data.code, 1);
  const meltedEq = aCore.bag.items.find((it) => String(it.b2a3se_id).startsWith("33"));
  const oreBeforeMelt = bagCount(aCore, 20300450);
  assert.equal((await callProto(env, a.account, a.player, 18445, { item_list: [{ id: meltedEq.i2d }, { id: meltedEq.i2d }] }, day1)).data.code, 1);
  assert.equal(bagCount(aCore, 20300450), oreBeforeMelt + 1);
});

test("restart persistence, day/period rollover (including period > 2 task wrap), and gift purchase limits", async (t) => {
  const dir = makeTempDir(t);
  const env1 = await openEnv(dir);
  const day1 = Date.UTC(2026, 11, 20, 12, 0, 0);
  const day2 = day1 + 86400 * 1000;
  const day16 = day1 + 15 * 86400 * 1000;
  const day31 = day1 + 30 * 86400 * 1000;

  const { account, player } = makePlayer(env1, "u_persist", "Persister", { fc: 300000 });
  await callProto(env1, account, player, 18336, { status: 1 }, day1);
  await callProto(env1, account, player, 18337, { status: 1 }, day1);
  await callProto(env1, account, player, 18325, { id: 3 }, day1);
  await callProto(env1, account, player, 18328, { id: 40, remark: "核心目标" }, day1);
  await callProto(env1, account, player, 18429, { gift_id: 4 }, day1);
  await callProto(env1, account, player, 18429, { gift_id: 4 }, day1);
  assert.equal((await callProto(env1, account, player, 18429, { gift_id: 4 }, day1)).data.code, 0);

  // Restart server with fresh store & dispatcher
  const env2 = await openEnv(dir);
  const acc2 = env2.store.getAccount("u_persist");
  const p2 = env2.store.getPlayer(player.id);
  const slgInfo = await callProto(env2, acc2, p2, 18301, {}, day1 + 60_000);
  assert.equal(slgInfo.data.auto_join_self_mass, 1);
  assert.equal(slgInfo.data.auto_join_other_mass, 1);
  assert.equal(slgInfo.data.skills.find((s) => s.id === 3)?.level, 1);
  const remarks = await callProto(env2, acc2, p2, 18327, {}, day1 + 60_000);
  assert.ok(remarks.data.point_list.some((x) => x.id === 40 && x.remark === "核心目标"));
  const gifts = await callProto(env2, acc2, p2, 18428, {}, day1 + 60_000);
  const g4 = gifts.data.list.find((g) => g.gift_id === 4);
  assert.equal(g4.count, 2);
  assert.equal(g4.is_buy, 0);

  // Day+1 resets daily aid count and daily task 1101
  await callProto(env2, acc2, p2, 18422, { task_id: 1101 }, day1 + 60_000);
  const tDay2 = await callProto(env2, acc2, p2, 18421, {}, day2);
  assert.equal(tDay2.data.task_list.find((x) => x.id === 1101)?.status, 1);

  // Period 2 (day 16) and Period 3 (day 31) wrap demon_scroll_cfg[14] tasks cleanly (never empty!)
  const p2Tasks = await callProto(env2, acc2, p2, 18421, {}, day16);
  assert.ok(p2Tasks.data.task_list.length >= 20, "period 2 should load tasks");
  const p3Tasks = await callProto(env2, acc2, p2, 18421, {}, day31);
  assert.ok(p3Tasks.data.task_list.length >= 20, "period 3 should wrap and load tasks");
});

test("hub live multi-client fan-out pushes and scheduler tick arrival/rally/daily settlement", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  assert.ok(env.scheduler.listJobs().includes("slg-core-tick"), "slg-core-tick job must be registered");

  const day1 = Date.UTC(2026, 11, 20, 12, 0, 0);
  const a = makePlayer(env, "u_hub_a", "LeaderA", { fc: 400000 });
  const b = makePlayer(env, "u_hub_b", "AllyB", { fc: 300000 });
  const c = makePlayer(env, "u_hub_c", "EnemyC", { fc: 300000 });
  // Ensure B is in same realm as A and C is in a different realm
  const aInfo = await callProto(env, a.account, a.player, 18301, {}, day1);
  const realmA = aInfo.data.realm;
  const bInfo = await callProto(env, b.account, b.player, 18301, {}, day1);
  b.player.state.slg.core.slg.realm = realmA;
  env.store.savePlayer(b.player);
  const cInfo = await callProto(env, c.account, c.player, 18301, {}, day1);
  c.player.state.slg.core.slg.realm = (realmA % 3) + 1;
  env.store.savePlayer(c.player);
  assert.ok(bInfo.data.realm >= 1 && cInfo.data.realm >= 1);

  const makeLiveSession = (account, player, sid) => {
    const received = [];
    const session = {
      sid,
      account,
      player,
      ws: { readyState: 1 },
      send: (rid, payload) => {
        const scFields = protocol.s1toc2.get(rid);
        assert.ok(scFields, `missing s1toc2 schema for ${rid}`);
        const decoded = decodeFields(scFields, parseSCFrame(buildSCFrame(rid, encodeFields(scFields, payload))).codec);
        received.push({ id: rid, data: decoded });
      },
    };
    env.hub.attach(session);
    return { session, received };
  };
  const liveA = makeLiveSession(a.account, a.player, "sA");
  const liveB = makeLiveSession(b.account, b.player, "sB");
  const liveC = makeLiveSession(c.account, c.player, "sC");

  // Refresh A's player index entry so realm matches B
  await callProto(env, b.account, b.player, 18301, {}, day1);
  await callProto(env, c.account, c.player, 18301, {}, day1);
  liveA.received.length = 0;
  liveB.received.length = 0;
  liveC.received.length = 0;

  // 1) A initiates a rally (18314) -> B gets 18323 + 18332; C gets 18323 (map-wide) but NOT 18332 (realm alert)
  const targetPoint = ((realmA % 3) + 1) * 10 + 1;
  const r1 = await callProto(env, a.account, a.player, 18314, { camp: 2, point_id: targetPoint, time_type: 1 }, day1);
  assert.equal(r1.data.code, 1);
  assert.ok(liveB.received.some((p) => p.id === 18323), "ally B must receive live 18323 rally update");
  assert.ok(liveB.received.some((p) => p.id === 18332), "ally B must receive live 18332 rally red-dot alert");
  assert.ok(liveC.received.some((p) => p.id === 18323), "enemy C must receive live 18323 map rally update");
  assert.ok(!liveC.received.some((p) => p.id === 18332), "enemy C should not receive realm-scoped 18332 alert");

  // 2) A marches camp 1 (18312) -> B & C receive live 18302 and 18306 pushes
  liveB.received.length = 0;
  liveC.received.length = 0;
  const m1 = await callProto(env, a.account, a.player, 18312, { camp: 1, point_id: targetPoint }, day1);
  assert.equal(m1.data.code, 1);
  assert.ok(liveB.received.some((p) => p.id === 18302), "B must receive live 18302 point update");
  assert.ok(liveB.received.some((p) => p.id === 18306), "B must receive live 18306 march update");
  assert.ok(liveC.received.some((p) => p.id === 18306), "C must receive live 18306 march update");

  // 3) Advance past march ETA and rally endTime, run scheduler tick -> settles both & pushes live via hub
  liveA.received.length = 0;
  liveB.received.length = 0;
  const futureMs = day1 + 310_000;
  await env.scheduler.runTick(futureMs);
  assert.ok(liveA.received.some((p) => p.id === 18303), "A must receive live 18303 after march/rally settlement");
  assert.ok(liveB.received.some((p) => p.id === 18306), "B must receive live 18306 after march arrival");
  assert.ok(liveB.received.some((p) => p.id === 18323), "B must receive live 18323 after rally settlement");
  assert.ok(liveB.received.some((p) => p.id === 18305), "B must receive live 18305 after rally disband");
  assert.ok(liveB.received.some((p) => p.id === 18302), "B must receive live 18302 after rally combat");

  const activeMasses = await callProto(env, a.account, a.player, 18319, {}, futureMs);
  assert.equal(activeMasses.data.list.length, 0, "expired rally must be settled and removed by scheduler");
  const pAfter = env.store.getPlayer(a.player.id);
  assert.equal(pAfter.state.slg.core.slg.teams[1].moveList.length, 0, "arrived march moveList must be cleared");
  assert.ok(pAfter.state.miscExt?.battle?.lastReplayId, "simulateBattle replay must be saved on SLG combat");

  // 4) Daily rollover triggers 18335 & 18423 hub broadcasts
  liveA.received.length = 0;
  liveB.received.length = 0;
  await env.scheduler.runTick(day1 + 2 * 86400 * 1000);
  assert.ok(liveA.received.some((p) => p.id === 18335), "A must receive daily 18335 broadcast");
  assert.ok(liveB.received.some((p) => p.id === 18335), "B must receive daily 18335 broadcast");
  assert.ok(liveA.received.some((p) => p.id === 18423), "A must receive daily 18423 XKHJ task reset broadcast");
  assert.ok(liveB.received.some((p) => p.id === 18423), "B must receive daily 18423 XKHJ task reset broadcast");
});
