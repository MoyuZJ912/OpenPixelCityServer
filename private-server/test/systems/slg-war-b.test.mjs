// Tests for systems/slg/war-b.js (49 protocol IDs: 21 maze + 14 kfdan + 13 jzhy + 32000)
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
import { ensureCore, addCurrency, getCurrency, addHeroByBase } from "../../src/systems/core/state.js";
import warB from "../../src/systems/slg/war-b.js";
import { buildDtlsHandlers } from "../../src/systems/activities/act-extra-b-dtls.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(HERE, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");
const protocol = loadProtocol(PROTO_PATH);
const realConfig = await loadConfigs(PROJECT_ROOT);

const MAZE_IDS = [
  20201, 20202, 20203, 20204, 20205, 20206, 20210, 20212, 20213, 20214,
  20216, 20217, 20218, 20219, 20220, 20222, 20223, 20224, 20226, 20227, 20228,
];
const KFDAN_IDS = [
  21700, 21701, 21702, 21703, 21704, 21705, 21706, 21707, 21708, 21709, 21710, 21711, 21712, 21713,
];
const JZHY_IDS = [
  21900, 21901, 21902, 21903, 21911, 21912, 21913, 21915, 21916, 21918, 21919, 21921, 21922,
];
const MISSING_IMPLEMENTED_IDS = [32000];
const SKIPPED_UNREGISTERED_IDS = [31411, 31420, 31907];
const ALL_IDS = [...MAZE_IDS, ...KFDAN_IDS, ...JZHY_IDS, ...MISSING_IMPLEMENTED_IDS];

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
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-slg-war-b-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function openEnv(dataDir, { withDtls = false } = {}) {
  const store = createStore({ dataDir, log: () => {} });
  const hub = createSessionHub({ protocol, store, log: () => {} });
  const scheduler = createScheduler({ tickMs: 30000, log: () => {}, ctx: { store, config: realConfig, protocol, hub } });
  const dispatch = createDispatcher({ protocol, store, config: realConfig, hub, scheduler, log: () => {} });
  await warB.register(dispatch, { protocol, store, config: realConfig, hub, scheduler, log: () => {} });
  if (withDtls) {
    for (const def of buildDtlsHandlers(protocol)) {
      if (protocol.c1tos2.has(def.id) && !dispatch.handlers.has(def.id)) {
        dispatch.register(def.id, def.fn, { status: def.status, path: def.path, note: def.note });
      }
    }
  }
  return { store, hub, scheduler, dispatch };
}

function makePlayer(env, uid, name, level = 55, fc = 250000) {
  env.store.getOrCreateAccount(uid, { channel: "local" });
  const p = env.store.createPlayer(uid, { name, sex: 1 });
  p.level = level;
  const { core } = ensureCore(p, realConfig);
  core.f2c = fc;
  addHeroByBase(realConfig, core, 101010);
  addHeroByBase(realConfig, core, 102020);
  env.store.savePlayer(p);
  return p;
}

async function callProto(env, player, id, body = {}, now = BASE_NOW) {
  const csFields = protocol.c1tos2.get(id);
  assert.ok(csFields, `missing c1tos2 schema for ${id}`);
  const csCodec = encodeFields(csFields, body);
  const csFrame = buildCSFrame(id, csCodec);
  const parsedCs = parseCSFrame(csFrame);
  assert.ok(parsedCs && parsedCs.id === id, `failed to parse CS frame for ${id}`);
  const reqData = decodeFields(csFields, parsedCs.payload);

  const sent = [];
  const session = {
    account: env.store.getAccount(player.uid),
    player,
    send(replyId, payload) {
      const scFields = protocol.s1toc2.get(replyId);
      assert.ok(scFields, `missing s1toc2 schema for ${replyId}`);
      const scCodec = encodeFields(scFields, payload);
      const scFrame = buildSCFrame(replyId, scCodec);
      const parsedSc = parseSCFrame(scFrame);
      assert.ok(parsedSc && parsedSc.id === replyId, `failed to parse SC frame for ${replyId}`);
      const decoded = decodeFields(scFields, parsedSc.codec);
      sent.push({ id: replyId, data: decoded });
    },
  };

  const origNow = Date.now;
  Date.now = () => now;
  try {
    await env.dispatch.invoke(session, id, reqData);
  } finally {
    Date.now = origNow;
  }

  const stat = env.dispatch.stats.get(id);
  assert.equal(stat?.errors || 0, 0, `dispatcher error on protocol ${id}`);
  const mainReply = [...sent].reverse().find((m) => m.id === id);
  assert.ok(mainReply, `handler ${id} must send reply for ${id}`);
  const pushes = sent.filter((m) => m !== mainReply);
  return { data: mainReply.data, pushes };
}

test("registers all 49 IDs with honest status, skips unused 31411/31420/31907, and round-trips all codecs", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const player = makePlayer(env, "u_rt", "RoundTripB", 55);

  assert.equal(ALL_IDS.length, 49);
  for (const skippedId of SKIPPED_UNREGISTERED_IDS) {
    assert.equal(env.dispatch.handlers.has(skippedId), false, `${skippedId} must remain unregistered`);
  }

  let implCount = 0;
  let partialCount = 0;
  for (const id of ALL_IDS) {
    assert.ok(env.dispatch.handlers.has(id), `missing handler for ${id}`);
    const meta = env.dispatch.metas.get(id);
    assert.ok(meta, `missing meta for ${id}`);
    assert.equal(meta.path, "systems/slg/war-b.js");
    if (id === 21706) {
      assert.equal(meta.status, "partial");
      partialCount++;
    } else {
      assert.equal(meta.status, "implemented");
      implCount++;
    }
  }
  assert.equal(implCount, 48);
  assert.equal(partialCount, 1);

  const sampleBodies = {
    20202: { i2n3dex: 2, o2p3_type: 1, a2r3g_list: [] },
    20203: { i2n3dex: 2 },
    20204: { i2s3_diff: 0 },
    20205: { i2n3dex: 2 },
    20206: { i2n3dex: 2 },
    20210: { i2n3dex: 7 },
    20212: { i2n3dex: 2, r2e3lic_index: 1 },
    20213: { i2n3dex: 13 },
    20214: { i2d: 1, n2u3m: 1 },
    20216: { l2i3st: [{ p2o3s: 1, i2d: 1 }] },
    20222: { i2s3_save: 1 },
    20223: { e2v3ent_type: 1 },
    20224: { i2d: 1 },
    21701: { r2a3ce: 1 },
    21707: { c2a3mp_type: 19 },
    21710: { t2i3me: 1700000000 },
    21712: { t2a3sk_id: 101 },
    21901: { i2d: 1 },
    21903: { l2e3v: 20, s2k3ill_id: 101 },
    21916: { t2a3sk_id: 1 },
  };

  for (const id of ALL_IDS) {
    const { data } = await callProto(env, player, id, sampleBodies[id] || {});
    assert.ok(data && typeof data === "object", `round-trip failed for ${id}`);
  }
});

test("maze full flow, idempotency, vanished guards, shop limits, sweep, and cycle reset", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const low = makePlayer(env, "u_maze_low", "LowMaze", 20);
  const player = makePlayer(env, "u_maze", "MazeHero", 60);
  const { core } = ensureCore(player, realConfig);

  // Difficulty lock for low-level player
  const locked = await callProto(env, low, 20204, { i2s3_diff: 1 });
  assert.equal(locked.data.c2o3de, 0);

  // Init layer 1
  const info1 = await callProto(env, player, 20201);
  assert.equal(info1.data.l2a3yer, 1);
  assert.ok(info1.data.e2v3ent_list.length >= 20);

  // Same-difficulty switch is idempotent (does not wipe events)
  const diffSame = await callProto(env, player, 20204, { i2s3_diff: 0 });
  assert.equal(diffSame.data.c2o3de, 1);

  // Select event 2 (row 1); siblings 3 and 4 become vanished (status 4)
  const sel2 = await callProto(env, player, 20202, { i2n3dex: 2, o2p3_type: 1, a2r3g_list: [] });
  assert.equal(sel2.data.c2o3de, 1);
  assert.ok(sel2.pushes.some((p) => p.id === 20208));

  // Selecting/moving/triggering vanished event 3 must fail
  assert.equal((await callProto(env, player, 20202, { i2n3dex: 3, o2p3_type: 1, a2r3g_list: [] })).data.c2o3de, 0);
  assert.equal((await callProto(env, player, 20203, { i2n3dex: 3 })).data.c2o3de, 0);
  assert.equal((await callProto(env, player, 20205, { i2n3dex: 3 })).data.c2o3de, 0);
  assert.equal((await callProto(env, player, 20212, { i2n3dex: 3, r2e3lic_index: 1 })).data.c2o3de, 0);

  // Settle battle event 2 -> pushes valid 20221 with both objects & extra battle fields
  const mazeCoinBefore = getCurrency(core, "r2e3d_cliff");
  const bat1 = await callProto(env, player, 20205, { i2n3dex: 2 });
  assert.equal(bat1.data.c2o3de, 1);
  const p20221 = bat1.pushes.find((p) => p.id === 20221);
  assert.ok(p20221, "must push 20221");
  assert.equal(p20221.data.r2e3sult1, 1);
  assert.equal(p20221.data.r2o3und_end, 3);
  assert.equal(p20221.data.r2o3und_max, 15);
  assert.equal(p20221.data.o2b3jects.length, 2);
  const firstReward = p20221.data.r2e3ward;
  assert.ok(firstReward.length > 0);
  // Re-triggering 20205 must not grant rewards again
  const coinAfterFirst = getCurrency(core, "r2e3d_cliff");
  assert.ok(coinAfterFirst > mazeCoinBefore);
  const bat2 = await callProto(env, player, 20205, { i2n3dex: 2 });
  assert.equal(bat2.data.c2o3de, 0);
  assert.equal(getCurrency(core, "r2e3d_cliff"), coinAfterFirst);

  // Enemy lineup + pick relic (same idempotent, different rejected)
  const enemyInfo = await callProto(env, player, 20206, { i2n3dex: 2 });
  assert.ok(enemyInfo.data.e2n3emy_hero_list.length >= 1);
  const relic1 = await callProto(env, player, 20212, { i2n3dex: 2, r2e3lic_index: 1 });
  assert.equal(relic1.data.c2o3de, 1);
  assert.ok(relic1.pushes.some((p) => p.id === 20209));
  assert.equal((await callProto(env, player, 20212, { i2n3dex: 2, r2e3lic_index: 1 })).data.c2o3de, 1);
  assert.equal((await callProto(env, player, 20212, { i2n3dex: 2, r2e3lic_index: 2 })).data.c2o3de, 0);

  // Recruit tavern event 7 adds a rent hero & pushes 20211
  const tavern = await callProto(env, player, 20210, { i2n3dex: 7 });
  assert.ok(tavern.data.h2e3ro_list.length >= 1);
  const chosenHeroId = tavern.data.h2e3ro_list[0].i2d;
  const rec = await callProto(env, player, 20202, { i2n3dex: 7, o2p3_type: 3, a2r3g_list: [{ a2r3g: chosenHeroId }] });
  assert.equal(rec.data.c2o3de, 1);
  assert.ok(rec.pushes.some((p) => p.id === 20211));

  // Feast (17) selects then heals once & rejects repeat when already done
  assert.equal((await callProto(env, player, 20202, { i2n3dex: 17, o2p3_type: 1, a2r3g_list: [] })).data.c2o3de, 1);
  const feast1 = await callProto(env, player, 20205, { i2n3dex: 17 });
  assert.equal(feast1.data.c2o3de, 1);
  assert.ok(feast1.pushes.some((p) => p.id === 20215));
  const feast2 = await callProto(env, player, 20205, { i2n3dex: 17 });
  assert.equal(feast2.data.c2o3de, 0);

  // Formation filters invalid entries & tickList rejects eventType=0
  assert.equal((await callProto(env, player, 20216, { l2i3st: [{ p2o3s: 1, i2d: 1 }, { p2o3s: 2, i2d: 0 }] })).data.c2o3de, 1);
  assert.equal(player.state.slg.warB.maze.formation.length, 1);
  assert.equal((await callProto(env, player, 20223, { e2v3ent_type: 0 })).data.c2o3de, 0);
  const tick1 = await callProto(env, player, 20223, { e2v3ent_type: 1 });
  assert.equal(tick1.data.c2o3de, 1);
  assert.equal(tick1.data.i2s3_tick, 1);
  const tick2 = await callProto(env, player, 20223, { e2v3ent_type: 1 });
  assert.equal(tick2.data.i2s3_tick, 0);

  // Panacea (22 -> p2a3nacea) fails without currency, succeeds with currency
  assert.equal((await callProto(env, player, 20218)).data.c2o3de, 0);
  addCurrency(core, "p2a3nacea", 1);
  assert.equal((await callProto(env, player, 20218)).data.c2o3de, 1);
  assert.equal(getCurrency(core, "p2a3nacea"), 0);

  // Shop validation & buy limit
  assert.equal((await callProto(env, player, 20214, { i2d: 1, n2u3m: 0 })).data.c2o3de, 0);
  assert.equal((await callProto(env, player, 20214, { i2d: 1, n2u3m: 50000 })).data.c2o3de, 0);
  // Shop item 1 costs 500 of currency 21 (r2e3d_cliff); reset balance to 0 first to test insufficient currency
  core.currency.r2e3d_cliff = 0;
  assert.equal((await callProto(env, player, 20214, { i2d: 1, n2u3m: 1 })).data.c2o3de, 0);
  addCurrency(core, "r2e3d_cliff", 1000);
  // 未遇见的商店商品不允许直接购买
  assert.equal((await callProto(env, player, 20214, { i2d: 1, n2u3m: 1 })).data.c2o3de, 0);
  if (!player.state.slg.warB.maze.encounteredShopIds.includes(1)) {
    player.state.slg.warB.maze.encounteredShopIds.push(1);
    env.store.savePlayer(player);
  }
  const buy1 = await callProto(env, player, 20214, { i2d: 1, n2u3m: 1 });
  assert.equal(buy1.data.c2o3de, 1);
  assert.equal(buy1.data.n2u3m, 1);
  assert.equal(getCurrency(core, "r2e3d_cliff"), 500);
  assert.equal((await callProto(env, player, 20214, { i2d: 1, n2u3m: 1 })).data.c2o3de, 0); // limit=1
  const shopAll = await callProto(env, player, 20220);
  assert.ok(shopAll.data.l2i3st.some((it) => it.i2d === 1 && it.b2u3y_times === 1));

  // Clear all 3 layers via boss 48 -> passTimes increments & achievement 1 claimable once
  assert.equal((await callProto(env, player, 20219)).data.c2o3de, 0);
  for (let layer = 1; layer <= 3; layer++) {
    await callProto(env, player, 20202, { i2n3dex: 48, o2p3_type: 1, a2r3g_list: [] });
    await callProto(env, player, 20205, { i2n3dex: 48 });
    const claim = await callProto(env, player, 20219);
    assert.equal(claim.data.c2o3de, 1);
    if (layer === 3) assert.ok(claim.pushes.some((p) => p.id === 20225 && p.data.p2a3ss_times === 1));
  }
  assert.equal((await callProto(env, player, 20219)).data.c2o3de, 0);
  assert.equal((await callProto(env, player, 20224, { i2d: 1 })).data.c2o3de, 1);
  assert.equal((await callProto(env, player, 20224, { i2d: 1 })).data.c2o3de, 0);

  // Sweep once per cycle
  assert.ok((await callProto(env, player, 20227)).data.r2e3ward.length > 0);
  const sw1 = await callProto(env, player, 20228);
  assert.equal(sw1.data.c2o3de, 1);
  assert.ok(sw1.pushes.some((p) => p.id === 20225 && p.data.p2a3ss_times === 2));
  assert.equal((await callProto(env, player, 20228)).data.c2o3de, 0);
  assert.equal((await callProto(env, player, 20227)).data.r2e3ward.length, 0);

  // After 2-day reset, passTimes & claimedAchievements persist while sweptToday resets
  const afterReset = await callProto(env, player, 20201, {}, BASE_NOW + 3 * DAY_MS);
  assert.equal(afterReset.data.l2a3yer, 1);
  assert.equal(afterReset.data.p2a3ss_times, 2);
  assert.ok(afterReset.data.r2e3ward.some((x) => x.i2d === 1));
  assert.ok((await callProto(env, player, 20227, {}, BASE_NOW + 3 * DAY_MS)).data.r2e3ward.length > 0);
});

test("kfdan multi-role matching, deleted-role resilience, replay pruning, tasks, and weekly reset", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const pA = makePlayer(env, "u_kf_a", "KfdanA", 60, 300000);
  const pB = makePlayer(env, "u_kf_b", "KfdanB", 58, 120000);
  const { core: coreA } = ensureCore(pA, realConfig);
  const goldBefore = getCurrency(coreA, "g2o3ld");

  // Invalid race & unregistered match rejected
  assert.equal((await callProto(env, pA, 21701, { r2a3ce: 99 })).data.c2o3de, 0);
  assert.equal((await callProto(env, pA, 21703)).data.c2o3de, 0);

  // Register race 1 grants sign reward once; switching race rejected
  assert.equal((await callProto(env, pA, 21701, { r2a3ce: 1 })).data.c2o3de, 1);
  assert.equal(getCurrency(coreA, "g2o3ld"), goldBefore + 50);
  assert.equal((await callProto(env, pA, 21701, { r2a3ce: 1 })).data.c2o3de, 1);
  assert.equal(getCurrency(coreA, "g2o3ld"), goldBefore + 50);
  assert.equal((await callProto(env, pA, 21701, { r2a3ce: 2 })).data.c2o3de, 0);

  // Register B in race 1 -> A matches real player B
  assert.equal((await callProto(env, pB, 21701, { r2a3ce: 1 })).data.c2o3de, 1);
  const matchA = await callProto(env, pA, 21703);
  assert.equal(matchA.data.c2o3de, 1);
  const p21704 = matchA.pushes.find((p) => p.id === 21704);
  assert.ok(p21704 && p21704.data.e2n3emy_name === "KfdanB");

  // Fight B via 21705 -> A wins, scores & enemy rank updated
  const fight1 = await callProto(env, pA, 21705, {}, BASE_NOW + 1000);
  assert.equal(fight1.data.c2o3de, 1);
  const p21708 = fight1.pushes.find((p) => p.id === 21708);
  assert.ok(p21708 && p21708.data.r2e3sult === 1);
  assert.equal(p21708.data.s2e3lf_now_rank, 1);
  assert.equal(p21708.data.e2n3emy_now_rank, 2);

  // Deleted-role resilience: remove B from global DB while A's pendingMatch points at B
  await callProto(env, pA, 21703, {}, BASE_NOW + 2000);
  const sysAcc = env.store.getAccount("__xk_slg_war_b_system__");
  delete sysAcc.slgWarBDb.kfdan.players[String(pB.id)];
  env.store.saveAccount(sysAcc);
  const fightDeleted = await callProto(env, pA, 21707, { c2a3mp_type: 19 }, BASE_NOW + 3000);
  assert.equal(fightDeleted.data.c2o3de, 1);

  // Corrupted self-match in pendingMatch is replaced safely
  pA.state.slg.warB.kfdan.pendingMatch = { id: pA.id, isRobot: 0, fc: 1, score: 1000, rank: 1, serverId: 1, name: "self" };
  const fightSelfGuard = await callProto(env, pA, 21707, { c2a3mp_type: 19 }, BASE_NOW + 4000);
  assert.equal(fightSelfGuard.data.c2o3de, 1);
  assert.notEqual(fightSelfGuard.pushes.find((p) => p.id === 21708).data.e2n3emy_name, "self");

  // Replay & missing/negative timestamp
  const validReplay = await callProto(env, pA, 21710, { t2i3me: Math.floor((BASE_NOW + 4000) / 1000) });
  assert.equal(validReplay.data.p2a3ck_list.length, 1);
  assert.equal((await callProto(env, pA, 21710, { t2i3me: -5 })).data.p2a3ck_list.length, 0);

  // Complete daily win task 102 (5 wins) and challenge task 101 (10 fights)
  assert.equal((await callProto(env, pA, 21712, { t2a3sk_id: 101 })).data.c2o3de, 0);
  for (let i = 0; i < 7; i++) {
    await callProto(env, pA, 21707, { c2a3mp_type: 19 }, BASE_NOW + 5000 + i * 1000);
  }
  assert.equal((await callProto(env, pA, 21712, { t2a3sk_id: 101 })).data.c2o3de, 1);
  assert.equal((await callProto(env, pA, 21712, { t2a3sk_id: 101 })).data.c2o3de, 0);
  assert.equal((await callProto(env, pA, 21712, { t2a3sk_id: 102 })).data.c2o3de, 1);
  // Season task 301 (complete 1 daily challenge task) is now claimable!
  assert.equal((await callProto(env, pA, 21712, { t2a3sk_id: 301 })).data.c2o3de, 1);
  assert.equal((await callProto(env, pA, 21712, { t2a3sk_id: 301 })).data.c2o3de, 0);

  // Replay map stays capped at 200 entries
  for (let i = 0; i < 210; i++) {
    sysAcc.slgWarBDb.kfdan.replays[String(100000 + i)] = { t2i3me: 100000 + i, o2b3ject_list: [], p2a3ck_list: [] };
  }
  env.store.saveAccount(sysAcc);
  await callProto(env, pA, 21707, { c2a3mp_type: 19 }, BASE_NOW + 20000);
  assert.ok(Object.keys(env.store.getAccount("__xk_slg_war_b_system__").slgWarBDb.kfdan.replays).length <= 200);

  // Weekly rollover resets DB & player state
  const nextWeek = BASE_NOW + 8 * DAY_MS;
  const infoNext = await callProto(env, pA, 21700, {}, nextWeek);
  assert.equal(infoNext.data.r2a3ce, 0);
  assert.equal(Object.keys(env.store.getAccount("__xk_slg_war_b_system__").slgWarBDb.kfdan.players).length, 0);
});

test("jzhy swords, reset refund/cd, hang-up partial progress, tasks, and boss ranking", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const pA = makePlayer(env, "u_jz_a", "JzhyA", 60, 200000);
  const pB = makePlayer(env, "u_jz_b", "JzhyB", 62, 350000);
  const { core: coreA } = ensureCore(pA, realConfig);

  // Init & fail guards
  await callProto(env, pA, 21900, {}, BASE_NOW);
  assert.equal((await callProto(env, pA, 21901, { i2d: 9 })).data.r2e3s, 0);
  assert.equal((await callProto(env, pA, 21901, { i2d: 1 })).data.r2e3s, 0); // missing material 31
  assert.equal((await callProto(env, pA, 21902)).data.r2e3s, 0); // nothing to reset
  assert.equal((await callProto(env, pA, 21903, { l2e3v: 20, s2k3ill_id: 101 })).data.r2e3s, 0); // level too low

  // Grant sword material 31 (s2u3n_coin) & upgrade sword 1 to level 20
  addCurrency(coreA, "s2u3n_coin", 5000);
  for (let i = 0; i < 20; i++) {
    const up = await callProto(env, pA, 21901, { i2d: 1 });
    assert.equal(up.data.r2e3s, 1);
    assert.equal(up.data.l2e3v, i + 1);
    assert.ok(up.pushes.some((p) => p.id === 21904));
  }

  // Pick talent skill at tier 20
  assert.equal((await callProto(env, pA, 21903, { l2e3v: 20, s2k3ill_id: 999 })).data.r2e3s, 0);
  const sk = await callProto(env, pA, 21903, { l2e3v: 20, s2k3ill_id: 101 });
  assert.equal(sk.data.r2e3s, 1);
  assert.ok(sk.pushes.some((p) => p.id === 21904));

  // Reset sword refunds material & triggers cooldown
  const matBeforeReset = getCurrency(coreA, "s2u3n_coin");
  const rst1 = await callProto(env, pA, 21902, {}, BASE_NOW);
  assert.equal(rst1.data.r2e3s, 1);
  assert.ok(getCurrency(coreA, "s2u3n_coin") > matBeforeReset);
  assert.equal((await callProto(env, pA, 21902, {}, BASE_NOW + 10)).data.r2e3s, 0); // cooldown

  // Hang-up partial progress preserved across < 60s claim
  const g0 = pA.state.slg.warB.jzhy.gainSec;
  const hShort = await callProto(env, pA, 21915, {}, BASE_NOW + 30000);
  assert.equal(hShort.data.g2a3in_sec, g0);
  const hTick = await callProto(env, pA, 21915, {}, BASE_NOW + 65000);
  assert.equal(hTick.data.g2a3in_sec, g0 + 60);

  // Guard progression pushes valid 21914 (with g2u3ard_id & monotonic r2e3play_id) & 21917
  const ch1 = await callProto(env, pA, 21913, {}, BASE_NOW + 70000);
  assert.equal(ch1.data.r2e3s, 1);
  assert.equal(ch1.data.g2u3ard_id, 1001);
  const p21914 = ch1.pushes.find((p) => p.id === 21914);
  assert.ok(p21914 && p21914.data.g2u3ard_id === 1001 && p21914.data.r2o3und_end === 3 && p21914.data.r2o3und_max === 15);
  assert.ok(ch1.pushes.some((p) => p.id === 21917));

  // Clear 19 more guards -> task 1 (20 guards) claimable once
  assert.equal((await callProto(env, pA, 21916, { t2a3sk_id: 1 })).data.r2e3s, 0);
  for (let i = 0; i < 19; i++) {
    assert.equal((await callProto(env, pA, 21913, {}, BASE_NOW + 71000 + i * 1000)).data.r2e3s, 1);
  }
  assert.equal((await callProto(env, pA, 21916, { t2a3sk_id: 1 })).data.r2e3s, 1);
  assert.equal((await callProto(env, pA, 21916, { t2a3sk_id: 1 })).data.r2e3s, 0);

  // Boss challenge ranking & monotonic non-colliding recordId in same second
  const bA = await callProto(env, pA, 21919, {}, BASE_NOW + 120000);
  const bB = await callProto(env, pB, 21919, {}, BASE_NOW + 120000);
  assert.equal(bA.data.r2e3s, 1);
  assert.equal(bB.data.r2e3s, 1);
  const recIdA = int64Num(bA.pushes.find((p) => p.id === 21920).data.r2e3play_id);
  const recIdB = int64Num(bB.pushes.find((p) => p.id === 21920).data.r2e3play_id);
  assert.notEqual(recIdA, recIdB);

  // Corrupted null entry in bossScores / bossRecords tolerated
  const sysAcc = env.store.getAccount("__xk_slg_war_b_system__");
  sysAcc.slgWarBDb.jzhy.bossScores.bad = null;
  sysAcc.slgWarBDb.jzhy.bossRecords.push(null);
  env.store.saveAccount(sysAcc);

  const rankList = await callProto(env, pA, 21922);
  assert.equal(rankList.data.l2i3st.length, 2);
  assert.equal(rankList.data.l2i3st[0].n2a3me, "JzhyB");
  assert.equal(rankList.data.s2e3lf_rank, 2);
  const records = await callProto(env, pA, 21921);
  assert.equal(records.data.l2i3st.length, 2);
});

test("missing protocol 32000 shares state with act-extra-b dtls and persists across restart", async (t) => {
  const dir = makeTempDir(t);
  const env1 = await openEnv(dir, { withDtls: true });
  const player = makePlayer(env1, "u_persist", "PersistHero", 60, 420000);

  // Call 32000 before any dtls action
  const m0 = await callProto(env1, player, 32000, {}, BASE_NOW);
  assert.equal(m0.data.status, 1);
  assert.equal(m0.data.fight_times, 5);
  assert.equal(m0.data.buy_times, 0);
  assert.equal(m0.data.left_buy_times, 10);
  assert.ok(m0.data.enemy_list.length >= 4, "rv32000 requires non-empty enemy_list");
  assert.equal(m0.data.top_three_list.length, 3);
  assert.equal(int64Num(m0.data.fc), 420000);
  assert.ok(m0.data.open_day >= 30);
  assert.ok(m0.data.end_sec > m0.data.begin_sec);

  // Mutate via dtls 32007 (buy 2 tickets) and confirm 32000 sees the exact same state
  const buy = await callProto(env1, player, 32007, { times: 2 }, BASE_NOW);
  assert.equal(buy.data.code, 1);
  const m1 = await callProto(env1, player, 32000, {}, BASE_NOW);
  assert.equal(m1.data.buy_times, 2);
  assert.equal(m1.data.left_buy_times, 8);
  assert.equal(m1.data.fight_times, 7);

  // Also mutate maze, kfdan, jzhy
  await callProto(env1, player, 20201, {}, BASE_NOW);
  await callProto(env1, player, 20202, { i2n3dex: 2, o2p3_type: 1, a2r3g_list: [] }, BASE_NOW);
  await callProto(env1, player, 21701, { r2a3ce: 1 }, BASE_NOW);
  await callProto(env1, player, 21705, {}, BASE_NOW);
  await callProto(env1, player, 21913, {}, BASE_NOW);
  await callProto(env1, player, 21919, {}, BASE_NOW);

  // Simulate server restart
  const env2 = await openEnv(dir, { withDtls: true });
  const reloaded = env2.store.getPlayer(player.id);
  assert.ok(reloaded);

  const rMaze = await callProto(env2, reloaded, 20201, {}, BASE_NOW + 1000);
  assert.equal(rMaze.data.e2v3ent_list.find((e) => e.i2n3dex === 2).s2t3atus, 1);
  const rKf = await callProto(env2, reloaded, 21700, {}, BASE_NOW + 1000);
  assert.equal(rKf.data.r2a3ce, 1);
  assert.equal((await callProto(env2, reloaded, 21713, {}, BASE_NOW + 1000)).data.r2a3nk, 1);
  const rJz = await callProto(env2, reloaded, 21911, {}, BASE_NOW + 1000);
  assert.equal(rJz.data.g2u3ard_id, 1001);
  assert.equal((await callProto(env2, reloaded, 21922, {}, BASE_NOW + 1000)).data.s2e3lf_rank, 1);
  const r32000 = await callProto(env2, reloaded, 32000, {}, BASE_NOW + 1000);
  assert.equal(r32000.data.buy_times, 2);
  assert.equal(r32000.data.fight_times, 7);

  // Daily rollover resets buy_times on 32000
  const rNextDay = await callProto(env2, reloaded, 32000, {}, BASE_NOW + DAY_MS);
  assert.equal(rNextDay.data.buy_times, 0);
  assert.equal(rNextDay.data.left_buy_times, 10);
  assert.equal(rNextDay.data.fight_times, 7);
});

test("kfdan uses simulateBattle for 21708 stats, pushes live 21702/21709 via hub, and registers slg-war-b-tick", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  assert.ok(env.scheduler.listJobs().includes("slg-war-b-tick"), "slg-war-b-tick job must be registered");

  const p1 = makePlayer(env, "u_kb_1", "KfdanAtk", 60, 350000);
  const p2 = makePlayer(env, "u_kb_2", "KfdanDef", 55, 220000);
  const received2 = [];
  env.hub.attach({
    sid: "kb2",
    account: env.store.getAccount(p2.uid),
    player: p2,
    ws: { readyState: 1 },
    send: (rid, payload) => {
      const scFields = protocol.s1toc2.get(rid);
      assert.ok(scFields);
      const decoded = decodeFields(scFields, parseSCFrame(buildSCFrame(rid, encodeFields(scFields, payload))).codec);
      received2.push({ id: rid, data: decoded });
    },
  });

  assert.equal((await callProto(env, p1, 21701, { r2a3ce: 1 }, BASE_NOW)).data.c2o3de, 1);
  assert.equal((await callProto(env, p2, 21701, { r2a3ce: 1 }, BASE_NOW)).data.c2o3de, 1);
  received2.length = 0;

  const battle = await callProto(env, p1, 21705, {}, BASE_NOW);
  assert.equal(battle.data.c2o3de, 1);
  const p21708 = battle.pushes.find((p) => p.id === 21708);
  assert.ok(p21708, "21705 must push 21708");
  const pack = p21708.data.p2a3ck_list[0];
  assert.ok(pack.r2o3und_end >= 1, "21708 pack must have simulated round_end");
  assert.ok(pack.p2_3stat.length >= 2, "21708 pack must have simulated p2_3stat");
  assert.ok(received2.some((p) => p.id === 21702), "opponent must receive live 21702 score/rank update via hub");
  assert.ok(received2.some((p) => p.id === 21709), "opponent must receive live 21709 battle log push via hub");
});
