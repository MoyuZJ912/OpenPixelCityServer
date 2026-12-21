// Comprehensive tests for systems/core-ext/hero-ext.js (94 target IDs: 88 registered, 6 pure S->C pushes).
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
import { createDispatcher, defaultForFields } from "../../src/systems/dispatch.js";
import { createScheduler } from "../../src/systems/scheduler.js";
import core from "../../src/systems/core/index.js";
import battle from "../../src/systems/battle/index.js";
import social from "../../src/systems/social/index.js";
import economy from "../../src/systems/economy/index.js";
import {
  ensureCore,
  addCurrency,
  getCurrency,
  addBagItem,
  bagCount,
  addHeroByBase,
  parseGain,
} from "../../src/systems/core/state.js";
import heroExt, { PURE_PUSH_IDS, ALL_HERO_EXT_HANDLERS } from "../../src/systems/core-ext/hero-ext.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(HERE, "../../../.."));
const PROTO_PATH = path.resolve(PROJECT_ROOT, "_meta/xkpro.decoded.json");

const TARGET_IDS = [
  12002, 12004, 12005, 12006, 12007, 12008, 12009, 12010, 12011, 12013, 12014, 12017, 12018, 12019, 12020, 12021, 12022, 12023, 12027, 12028, 12029, 12030, 12034, 12035, 12036, 12037, 12038, 12045, 12046, 12047, 12048, 12049, 12050, 12051, 12052, 12055, 12056, 12057, 12058, 12059, 12060, 12061, 12062, 12063, 12064, 12065, 12066, 12067, 12068, 12069, 12071, 12072, 12073, 12074, 12075, 12076, 12077, 12078, 12079, 12080, 12081, 12082, 12083, 12086, 12087, 12088, 12089, 12090, 12091, 12092, 12093, 12094, 12095, 12096, 12097, 12098, 12100, 12101, 12102, 12103, 12104, 12105, 12106, 12107, 12108, 12110, 12112, 12113, 12114, 12200, 12201, 12210, 12211, 12212,
];

const EXPECTED_PUSH_IDS = [12002, 12006, 12007, 12011, 12093, 12200];
const REGISTERED_IDS = TARGET_IDS.filter((id) => !EXPECTED_PUSH_IDS.includes(id));

const protocol = loadProtocol(PROTO_PATH);
const config = await loadConfigs(PROJECT_ROOT);

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-hero-ext-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function openEnv(dataDir, { withAll = true } = {}) {
  const store = createStore({ dataDir, log: () => {} });
  const dispatch = createDispatcher({ protocol, store, config, log: () => {} });
  const preExisting = new Set();
  if (withAll) {
    for (const g of [core, battle, social, economy]) {
      await g.register(dispatch, { protocol, store, config, log: () => {} });
    }
    for (const id of dispatch.handlers.keys()) preExisting.add(id);
  }
  const scheduler = createScheduler({ tickMs: 60000, log: () => {} });
  const count = await heroExt.register(dispatch, { protocol, store, config, scheduler, log: () => {} });
  assert.ok(scheduler.listJobs().includes("core.dailyTaskReset"));
  return { store, dispatch, count, preExisting };
}

function makePlayer(env, uid = "u_hero_1", name = "测试领主") {
  env.store.getOrCreateAccount(uid, { channel: "local" });
  const p = env.store.createPlayer(uid, { name, sex: 1 });
  p.level = 50;
  const { core } = ensureCore(p, config);
  addCurrency(core, "g2o3ld", 50000);
  addCurrency(core, "c2o3in", 5000000);
  addCurrency(core, "h2e3ro_exp", 5000000);
  addCurrency(core, "s2t3ar_coin", 500);
  addCurrency(core, "yinghun_exp", 10000);
  env.store.savePlayer(p);
  return p;
}

function makeSession(store, player) {
  const live = store.getPlayer(player.id);
  return {
    uid: live.uid,
    account: store.getAccount(live.uid),
    playerId: live.id,
    player: live,
    sent: [],
    send(id, data) {
      this.sent.push({ id, data });
    },
    sendRaw() {},
    close() {},
    kick() {},
  };
}

async function call(env, player, id, reqData = {}) {
  const cFields = protocol.c1tos2.get(id);
  assert.ok(cFields, `missing c1tos2 schema for ${id}`);
  const cPayload = { ...defaultForFields(cFields, 0), ...reqData };
  const cBytes = encodeFields(cFields, cPayload);
  const csFrame = buildCSFrame(id, cBytes);
  const parsedCs = parseCSFrame(csFrame);
  assert.equal(parsedCs.id, id);
  const decodedCs = decodeFields(cFields, parsedCs.payload);

  const session = makeSession(env.store, player);
  await env.dispatch.invoke(session, id, decodedCs);
  assert.ok(session.sent.length >= 1, `expected response for ${id}`);

  const decodedMsgs = [];
  for (const msg of session.sent) {
    const sFields = protocol.s1toc2.get(msg.id);
    assert.ok(sFields, `missing s1toc2 schema for ${msg.id}`);
    const sBytes = encodeFields(sFields, msg.data);
    const scFrame = buildSCFrame(msg.id, sBytes);
    const parsedSc = parseSCFrame(scFrame);
    assert.equal(parsedSc.id, msg.id);
    decodedMsgs.push({ id: parsedSc.id, data: decodeFields(sFields, parsedSc.codec) });
  }
  const primary = decodedMsgs.find((m) => m.id === id);
  assert.ok(primary, `expected primary reply ${id}`);
  return { data: primary.data, all: decodedMsgs };
}

test("manifest audit: 88 registered, 6 pure pushes skipped, zero conflict with registerAll", async (t) => {
  const env = await openEnv(makeTempDir(t));
  assert.deepEqual([...PURE_PUSH_IDS].sort((a, b) => a - b), EXPECTED_PUSH_IDS);
  assert.equal(TARGET_IDS.length, 94);
  assert.equal(REGISTERED_IDS.length, 88);
  assert.equal(ALL_HERO_EXT_HANDLERS.length, 88);
  assert.equal(env.count, 88);

  const overlap = TARGET_IDS.filter((id) => env.preExisting.has(id));
  assert.deepEqual(overlap, []);
  for (const pushId of EXPECTED_PUSH_IDS) {
    assert.equal(env.dispatch.handlers.has(pushId), false, `push ${pushId} must not be registered`);
  }
  for (const id of REGISTERED_IDS) {
    assert.equal(env.dispatch.handlers.has(id), true, `expected ${id} registered`);
    const meta = env.dispatch.metas.get(id);
    assert.ok(["implemented", "partial"].includes(meta.status), `bad status for ${id}`);
    assert.ok(meta.path.includes("hero-ext.js"));
  }
  assert.equal(env.dispatch.handlers.has(12015), true);
  assert.equal(env.dispatch.handlers.has(12016), true);

  let impl = 0;
  let part = 0;
  for (const id of REGISTERED_IDS) {
    if (env.dispatch.metas.get(id).status === "implemented") impl++;
    else part++;
  }
  assert.equal(impl + part, 88);
  t.diagnostic(`hero-ext handlers: total=${env.count}, implemented=${impl}, partial=${part}, skipped_push=${PURE_PUSH_IDS.length}`);
});

test("codec round-trip smoke across all 88 registered C->S handlers", async (t) => {
  const env = await openEnv(makeTempDir(t));
  const p = makePlayer(env);
  for (const id of REGISTERED_IDS) {
    const { data, all } = await call(env, p, id, {});
    assert.equal(typeof data, "object", `handler ${id} returned non-object`);
    assert.ok(all.length >= 1);
  }
});

test("codex, star-up, lock, rebirth, resolve, return, auto-resolve & grid expand", async (t) => {
  const env = await openEnv(makeTempDir(t));
  const p = makePlayer(env);
  const live = env.store.getPlayer(p.id);
  const { core } = ensureCore(live, config);
  const hMain = core.heroes.list[0];
  hMain.s2t3ar = 4; // 202020 s2t3ar_first=4, s2t3ar_max=5
  hMain.l2e3vel = 10;
  hMain.s2t3age = 1;
  const hFodder = addHeroByBase(config, core, 101010, 3);
  hFodder.l2e3vel = 5;
  const hLocked = addHeroByBase(config, core, 201010, 3);
  const hExtra = addHeroByBase(config, core, 301010, 4);
  const hReturn = addHeroByBase(config, core, 105010, 6); // init_star=5, max=31, realm=1
  // Seed star-up / return cost items
  addBagItem(core, 20110101, 5000, config);
  addBagItem(core, 20110103, 5, config);
  env.store.savePlayer(live);

  // 12005 codex & 12030 summary
  const codex = (await call(env, p, 12005)).data;
  assert.ok(codex.i2d3s.some((x) => x.b2a3se_id === hMain.b2a3se_id));
  const summary = (await call(env, p, 12030)).data;
  assert.ok(summary.l2i3st.length >= 4);

  // 12074 claim codex reward + 12007 push + idempotency
  const claim1 = await call(env, p, 12074, { b2a3se_id: hMain.b2a3se_id });
  assert.equal(claim1.data.c2o3de, 1);
  assert.ok(claim1.all.some((m) => m.id === 12007));
  const claim2 = await call(env, p, 12074, { b2a3se_id: hMain.b2a3se_id });
  assert.equal(claim2.data.c2o3de, 0);

  // 12009 lock hero & verify star-up/resolve block locked hero
  const lockRes = await call(env, p, 12009, { i2d: hLocked.i2d, l2o3ck: 1 });
  assert.equal(lockRes.data.c2o3de, 1);
  assert.equal(lockRes.data.l2o3ck, 1);
  assert.ok(lockRes.all.some((m) => m.id === 12002));

  const badStarLocked = (await call(env, p, 12004, { i2d: hMain.i2d, c2o3st_ids: [{ c2o3st_id: hLocked.i2d }] })).data;
  assert.equal(badStarLocked.c2o3de, 0);
  const badStarSelf = (await call(env, p, 12004, { i2d: hMain.i2d, c2o3st_ids: [{ c2o3st_id: hMain.i2d }] })).data;
  assert.equal(badStarSelf.c2o3de, 0);
  const badStarDup = (await call(env, p, 12004, { i2d: hMain.i2d, c2o3st_ids: [{ c2o3st_id: hFodder.i2d }, { c2o3st_id: hFodder.i2d }] })).data;
  assert.equal(badStarDup.c2o3de, 0);

  // 12004 real star-up consumes fodder + refunds fodder exp + pushes 12002
  const expBefore = getCurrency(ensureCore(env.store.getPlayer(p.id), config).core, "h2e3ro_exp");
  const starOk = await call(env, p, 12004, { i2d: hMain.i2d, c2o3st_ids: [{ c2o3st_id: hFodder.i2d }], t2y3pe: 1 });
  assert.equal(starOk.data.c2o3de, 1);
  assert.equal(starOk.data.s2t3ar, 5);
  assert.ok(starOk.all.some((m) => m.id === 12002));
  const afterStar = ensureCore(env.store.getPlayer(p.id), config).core;
  assert.equal(afterStar.heroes.list.some((h) => h.i2d === hFodder.i2d), false);
  assert.ok(getCurrency(afterStar, "h2e3ro_exp") >= expBefore);

  // 12008 rebirth uses free reset count (5 -> 4) and refunds materials
  const rb1 = (await call(env, p, 12008, { i2d: hMain.i2d })).data;
  assert.equal(rb1.c2o3de, 1);
  assert.equal(rb1.f2r3ee_time, 4);
  const hMainAfter = ensureCore(env.store.getPlayer(p.id), config).core.heroes.list.find((h) => h.i2d === hMain.i2d);
  assert.equal(hMainAfter.l2e3vel, 1);
  assert.equal(hMainAfter.s2t3age, 0);

  // 12013 resolve rejects locked hero, accepts unlocked extra hero
  const resBad = (await call(env, p, 12013, { i2d3s: [{ i2d: hLocked.i2d }] })).data;
  assert.equal(resBad.c2o3de, 0);
  const resOk = (await call(env, p, 12013, { i2d3s: [{ i2d: hExtra.i2d }] })).data;
  assert.equal(resOk.c2o3de, 1);
  assert.equal(ensureCore(env.store.getPlayer(p.id), config).core.heroes.list.some((h) => h.i2d === hExtra.i2d), false);

  // 12014 return hero & 12098 free time
  const backFree = (await call(env, p, 12098)).data;
  assert.equal(backFree.free_time, 0);
  const retOk = (await call(env, p, 12014, { i2d: hReturn.i2d })).data;
  assert.equal(retOk.c2o3de, 1);
  assert.equal(retOk.b2a3ck_count, 1);
  assert.ok(retOk.i2t3em_gain.length >= 1);

  // 12017 / 12018 auto_resolve
  assert.equal((await call(env, p, 12018, { a2u3to_resolve: 1 })).data.c2o3de, 1);
  const ar = (await call(env, p, 12017)).data;
  assert.equal(ar.a2u3to_resolve, 1);
  assert.equal(ar.f2r3ee_time, 4);

  // 12010 expand hero bag grid
  const goldBefore = getCurrency(ensureCore(env.store.getPlayer(p.id), config).core, "g2o3ld");
  const expGrid = (await call(env, p, 12010)).data;
  assert.equal(expGrid.c2o3de, 1);
  assert.equal(expGrid.a2d3d_count, 10);
  assert.equal(expGrid.g2i3rd_count, 310);
  assert.ok(getCurrency(ensureCore(env.store.getPlayer(p.id), config).core, "g2o3ld") < goldBefore);
});

test("fashion, SL skill, equip comb/lock/decompose, formation plans & stage-up", async (t) => {
  const env = await openEnv(makeTempDir(t));
  const p = makePlayer(env);
  const live = env.store.getPlayer(p.id);
  const { core } = ensureCore(live, config);
  const hFashion = addHeroByBase(config, core, 105010, 5);
  // Real fashion: 10501011 requires item 61050301
  addBagItem(core, 61050301, 2, config);
  // Real comb recipe: c4o5mb_cfg[3][101]: 3x 50110101 + 1000 coin -> 1x 50110201
  addBagItem(core, 50110101, 6, config);
  // Stage-up items
  addBagItem(core, 20110101, 500, config);
  // Extra equipment for lock/decompose
  const eq = addBagItem(core, 33200101, 1, config, { forceNew: true });
  env.store.savePlayer(live);

  // 12020 before owning fails
  assert.equal((await call(env, p, 12020, { h2e3ro_id: hFashion.i2d, f2a3shion_id: 10501011 })).data.r2e3s, 0);
  // 12021 activate fashion (config max star is 1, second call rejects as maxed)
  assert.equal((await call(env, p, 12021, { h2e3ro_id: hFashion.i2d, f2a3shion_id: 10501011 })).data.r2e3s, 1);
  assert.equal((await call(env, p, 12021, { h2e3ro_id: hFashion.i2d, f2a3shion_id: 10501011 })).data.r2e3s, 0);
  const fl = (await call(env, p, 12019, { h2e3ro_base_id: 105010 })).data;
  assert.equal(fl.f2a3shion_list[0].f2a3shion_id, 10501011);
  assert.equal(fl.f2a3shion_list[0].s2t3ar, 1);
  // 12020 unwear & wear, 12022 preview
  assert.equal((await call(env, p, 12020, { h2e3ro_id: hFashion.i2d, f2a3shion_id: 0 })).data.r2e3s, 1);
  assert.equal((await call(env, p, 12020, { h2e3ro_id: hFashion.i2d, f2a3shion_id: 10501011 })).data.r2e3s, 1);
  assert.equal((await call(env, p, 12022, { h2e3ro_id: hFashion.i2d, f2a3shion_id: 10501011 })).data.r2e3s, 1);

  // 12023 SL skill info
  const sl = (await call(env, p, 12023, { base_id: 105010 })).data;
  assert.equal(sl.base_id, 105010);
  assert.ok(sl.list.length > 0);
  assert.equal(sl.star, 5);

  // 12038 specific comb & 12037 preview & 12036 quick comb
  assert.equal((await call(env, p, 12038, { c2o3mb_id: 101, c2o3mb_num: 1 })).data.r2e3s, 1);
  assert.equal(bagCount(ensureCore(env.store.getPlayer(p.id), config).core, 50110201), 1);
  const prevComb = (await call(env, p, 12037, { p2o3s: 0 })).data;
  assert.ok(prevComb.l2i3st.length >= 1);
  assert.equal((await call(env, p, 12036, { p2o3s: 0 })).data.r2e3s, 1);

  // 12034 lock blocks 12035 decompose
  assert.equal((await call(env, p, 12034, { i2t3em_id: eq.i2d, i2s3_lock: 1 })).data.r2e3s, 1);
  assert.equal((await call(env, p, 12035, { i2t3em_id: eq.i2d })).data.r2e3s, 0);
  assert.equal((await call(env, p, 12034, { i2t3em_id: eq.i2d, i2s3_lock: 0 })).data.r2e3s, 1);
  assert.equal((await call(env, p, 12035, { i2t3em_id: eq.i2d })).data.r2e3s, 1);

  // 12027..12029 legacy resonance
  assert.equal((await call(env, p, 12029)).data.l2e3v, 1);
  assert.equal((await call(env, p, 12027)).data.l2e3v, 1);
  assert.ok((await call(env, p, 12028)).data.l2i3st.length >= 1);

  // Formation plans 12048 -> 12051 -> 12045 -> 12055 -> 12050 -> 12047
  assert.equal((await call(env, p, 12048, { n2u3m: 1, s2i3gn: 7, p2o3s_list: [{ p2o3s: 1, i2d: hFashion.i2d }], b2e3ast_list: [] })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12051, { n2u3m: 1, n2a3me: "主力队" })).data.c2o3de, 1);
  const plans = (await call(env, p, 12045)).data;
  assert.equal(plans.p2l3an_list.length, 1);
  assert.equal(plans.p2l3an_list[0].n2a3me, "主力队");
  assert.equal((await call(env, p, 12055, { h2e3ro_id: hFashion.i2d })).data.f2i3eld_list.length, 1);
  assert.equal((await call(env, p, 12050, { n2u3m: 1 })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12046, { n2u3m: 2 })).data.c2o3de, 0);
  assert.equal((await call(env, p, 12056, { l2i3st: [{ t2y3pe: 1, b2e3ast_list: [], p2a3ram: "ok" }] })).data.c2o3de, 1);
  assert.ok((await call(env, p, 12052)).data.s2t3rength_num >= 1);
  assert.equal((await call(env, p, 12047, { n2u3m: 1 })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12049)).data.p2l3an_list.length, 1);

  // 12057 stage-up & 12058..12061 preset
  assert.equal((await call(env, p, 12057, { h2e3ro_id: hFashion.i2d })).data.c2o3de, 1);
  assert.equal(ensureCore(env.store.getPlayer(p.id), config).core.heroes.list.find((h) => h.i2d === hFashion.i2d).s2t3age, 1);
  assert.equal((await call(env, p, 12059, { h2e3ro_id: hFashion.i2d })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12058)).data.h2e3ro_id, hFashion.i2d);
  assert.equal((await call(env, p, 12060)).data.c2o3de, 1);
  assert.equal((await call(env, p, 12061)).data.c2o3de, 1);
});

test("jiangxing runes, emaki star-map, clue codex, aura, awaken & hero link", async (t) => {
  const env = await openEnv(makeTempDir(t));
  const p = makePlayer(env);
  const live = env.store.getPlayer(p.id);
  const { core } = ensureCore(live, config);
  const h1 = addHeroByBase(config, core, 105010, 16);
  const h2 = addHeroByBase(config, core, 205010, 6);
  const hMagic = addHeroByBase(config, core, 115010, 5);
  h2.l2e3vel = 40;
  h2.s2t3ar = 10;
  // Rune 1 item: 90110101 (1 to activate, 2 to star 1; plus extra for decompose)
  addBagItem(core, 90110101, 5, config);
  const runeDecomp = addBagItem(core, 90110102, 1, config, { forceNew: true });
  // Awakening cost item
  addBagItem(core, 20110101, 5000, config);
  // Link weapon cost for 115010 step 1: {1115010,10},{20110101,1000}
  addBagItem(core, 1115010, 10, config);
  // Inject materials for 12091
  addBagItem(core, 20110901, 50, config);
  addBagItem(core, 20110902, 50, config);
  addBagItem(core, 20110904, 50, config);
  // Clue codex hero group 1 needs >= 2 heroes (e.g. 204030, etc.)
  const rc2 = Object.values(config.get("r4e5c_camp_cfg")["2"]).filter((r) => r.t2y3pe === 1);
  for (let i = 0; i < 2; i++) addHeroByBase(config, core, rc2[i].b2a3se_id, 5);
  env.store.savePlayer(live);

  // Jiangxing 12063 -> 12064 -> 12068 -> 12069 -> 12066 -> 12067 -> 12062 -> 12065
  assert.equal((await call(env, p, 12063, { i2d: 1 })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12064, { i2d: 1, l2i3st: [] })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12068, { h2e3ro_id: h1.i2d, i2d: 1, p2o3s: 1, b2e3_hero_id: 0 })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12069, { h2e3ro_id: h1.i2d, t2y3pe: 0, p2o3s: 0 })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12069, { h2e3ro_id: h1.i2d, t2y3pe: 1, p2o3s: 0 })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12066)).data.b2u3y_num, 1);
  assert.equal((await call(env, p, 12067, { p2o3s: 1, i2d3s: [{ i2d: 1 }] })).data.c2o3de, 1);
  const jx = (await call(env, p, 12062)).data;
  assert.equal(jx.l2i3st.length, 1);
  assert.equal(jx.l2i3st[0].s2t3ar, 2);
  assert.equal((await call(env, p, 12065, { l2o3ss: [{ i2t3em_id: runeDecomp.i2d }] })).data.c2o3de, 1);

  // Jiangxing crystal inject & breakthrough 12090..12092
  assert.equal((await call(env, p, 12091, { c2o3lor: 1, l2i3st: [{ i2t3em_id: 20110901, n2u3m: 20 }] })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12091, { c2o3lor: 2, l2i3st: [{ i2t3em_id: 20110902, n2u3m: 3 }] })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12091, { c2o3lor: 3, l2i3st: [{ i2t3em_id: 20110904, n2u3m: 1 }] })).data.c2o3de, 1);
  const jxUp = (await call(env, p, 12092)).data;
  assert.equal(jxUp.c2o3de, 1);
  assert.equal(jxUp.l2e3v, 1);
  assert.equal((await call(env, p, 12090)).data.l2e3v, 1);

  // Emaki star-map: prerequisite check on node 111 before 101
  assert.equal((await call(env, p, 12075, { s2t3ar_map_id: 1, s2t3ar_pos: 111 })).data.c2o3de, 0);
  assert.equal((await call(env, p, 12075, { s2t3ar_map_id: 1, s2t3ar_pos: 101 })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12075, { s2t3ar_map_id: 1, s2t3ar_pos: 111 })).data.c2o3de, 1);
  const em = (await call(env, p, 12071)).data;
  assert.equal(em.s2t3ar_map_list[0].s2t3ar_pos_list.length, 2);
  assert.ok((await call(env, p, 12072)).data.e2m3aki_list.length >= 0);
  assert.ok((await call(env, p, 12073)).data.s2t3ar_map_list.length === 1);
  const starBeforeReset = (await call(env, p, 12077)).data.s2t3ar_val;
  const resetOk = (await call(env, p, 12076)).data;
  assert.equal(resetOk.c2o3de, 1);
  assert.ok(resetOk.s2t3ar_val > starBeforeReset);
  assert.equal((await call(env, p, 12076)).data.c2o3de, 0); // cooldown enforced

  // Clue codex 12078 / 12079
  const cc = (await call(env, p, 12078)).data;
  assert.ok(cc.l2i3st.some((g) => g.t2y3pe === 1 && g.h2e3ro_list.length >= 2));
  assert.equal((await call(env, p, 12079, { i2d: 1 })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12079, { i2d: 1 })).data.c2o3de, 0);

  // Lineup aura 12080 (per h4e5ro_cfg[7]: 6->6, 3+3->3, 2+2+2->1, 3+2->2, 2+1+1->0)
  const aura = (await call(env, p, 12080, {
    f2l3ag: 1,
    l2i3st: Array.from({ length: 6 }, () => ({ b2a3se_id: 101010, s2t3ar: 5 })),
  })).data;
  assert.equal(aura.i2d, 6);
  const aura32 = (await call(env, p, 12080, {
    f2l3ag: 1,
    l2i3st: [
      { b2a3se_id: 101010, s2t3ar: 5 },
      { b2a3se_id: 101010, s2t3ar: 5 },
      { b2a3se_id: 101010, s2t3ar: 5 },
      { b2a3se_id: 201010, s2t3ar: 5 },
      { b2a3se_id: 201010, s2t3ar: 5 },
    ],
  })).data;
  assert.equal(aura32.i2d, 2);
  const aura211 = (await call(env, p, 12080, {
    f2l3ag: 1,
    l2i3st: [
      { b2a3se_id: 101010, s2t3ar: 5 },
      { b2a3se_id: 101010, s2t3ar: 5 },
      { b2a3se_id: 201010, s2t3ar: 5 },
      { b2a3se_id: 301010, s2t3ar: 5 },
    ],
  })).data;
  assert.equal(aura211.i2d, 0);
  const aura33 = (await call(env, p, 12080, {
    f2l3ag: 1,
    l2i3st: [
      { b2a3se_id: 101010, s2t3ar: 5 },
      { b2a3se_id: 101010, s2t3ar: 5 },
      { b2a3se_id: 101010, s2t3ar: 5 },
      { b2a3se_id: 201010, s2t3ar: 5 },
      { b2a3se_id: 201010, s2t3ar: 5 },
      { b2a3se_id: 201010, s2t3ar: 5 },
    ],
  })).data;
  assert.equal(aura33.i2d, 3);
  const aura222 = (await call(env, p, 12080, {
    f2l3ag: 1,
    l2i3st: [
      { b2a3se_id: 101010, s2t3ar: 5 },
      { b2a3se_id: 101010, s2t3ar: 5 },
      { b2a3se_id: 201010, s2t3ar: 5 },
      { b2a3se_id: 201010, s2t3ar: 5 },
      { b2a3se_id: 301010, s2t3ar: 5 },
      { b2a3se_id: 301010, s2t3ar: 5 },
    ],
  })).data;
  assert.equal(aura222.i2d, 1);

  // Awaken 12081 gate on low-star h2 vs success on 16-star h1
  assert.equal((await call(env, p, 12081, { i2d: h2.i2d, c2l3ass: 1 })).data.c2o3de, 0);
  const awOk = (await call(env, p, 12081, { i2d: h1.i2d, c2l3ass: 1 })).data;
  assert.equal(awOk.c2o3de, 1);
  assert.equal((await call(env, p, 12082, { i2d: h1.i2d, a2w3ake_id: 1, s2k3ill_id: 101 })).data.c2o3de, 1);
  const awQ = (await call(env, p, 12083, { i2d: h1.i2d })).data;
  assert.equal(awQ.a2w3ake_skills[0].s2k3ill_id, 101);

  // Hero link 12089 preview -> 12086 link -> 12088 weapon -> 12087 unlink restore
  const prevLink = (await call(env, p, 12089, { m2a3gic_id: hMagic.i2d, n2o3rmal_id: h2.i2d })).data;
  assert.equal(prevLink.c2o3de, 1);
  assert.equal(prevLink.l2i3st[0].l2e3vel, 40);
  assert.equal((await call(env, p, 12086, { m2a3gic_id: hMagic.i2d, n2o3rmal_id: h2.i2d })).data.c2o3de, 1);
  assert.equal(ensureCore(env.store.getPlayer(p.id), config).core.heroes.list.find((h) => h.i2d === hMagic.i2d).s2t3ar, 10);
  assert.equal((await call(env, p, 12088, { m2a3gic_id: hMagic.i2d })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12087, { m2a3gic_id: hMagic.i2d })).data.c2o3de, 1);
  assert.equal(ensureCore(env.store.getPlayer(p.id), config).core.heroes.list.find((h) => h.i2d === hMagic.i2d).s2t3ar, 5);
});

test("henshin, lord equips 1..12, trial heroes, god hall, yinghun & restart persistence", async (t) => {
  const dataDir = makeTempDir(t);
  const env = await openEnv(dataDir);
  const p = makePlayer(env);
  const live = env.store.getPlayer(p.id);
  const { core } = ensureCore(live, config);
  const hMain = addHeroByBase(config, core, 105010, 16);
  const hFodder = addHeroByBase(config, core, 205010, 5);
  // Henshin items
  addBagItem(core, 20111003, 5, config);
  addBagItem(core, 190103010, 2, config);
  // Lord equip fire refine item: 20110202
  addBagItem(core, 20110202, 50, config);
  const eq1 = addBagItem(core, 33200101, 1, config, { forceNew: true });
  const eq2 = addBagItem(core, 33200101, 1, config, { forceNew: true });
  // Yinghun items: wake 20140104, star 20140103
  addBagItem(core, 20140104, 2, config);
  addBagItem(core, 20140103, 30, config);
  env.store.savePlayer(live);

  // Henshin 12094..12097 (+ 12093 push)
  const jul = (await call(env, p, 12094, { u2s3e_item_list: [{ i2t3em_id: 20111003, n2u3m: 5 }] })).data;
  assert.equal(jul.c2o3de, 1);
  assert.ok(jul.j2u3_ling_lvl >= 1);
  assert.equal((await call(env, p, 12095, { t2r3ammels_id: 1 })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12096, { g2r3oup: 1, h2e3nshin_id: 191104010 })).data.c2o3de, 1);
  const rst = await call(env, p, 12097, { g2r3oup: 1 });
  assert.equal(rst.data.c2o3de, 1);
  assert.ok(rst.all.some((m) => m.id === 12093));

  // Lord equips 12100..12108
  assert.equal((await call(env, p, 12103, { p2o3s: 1, i2t3em_id: eq1.i2d })).data.r2e3s, 1);
  assert.equal((await call(env, p, 12101, { p2o3s: 1 })).data.r2e3s, 1);
  assert.equal((await call(env, p, 12108, { p2o3s: 1 })).data.r2e3s, 1);
  assert.equal((await call(env, p, 12102)).data.r2e3s, 1);
  assert.equal((await call(env, p, 12104, { p2o3s: 1 })).data.r2e3s, 1);
  assert.equal((await call(env, p, 12105, { p2o3s_list: [{ p2o3s: 2, i2t3em_id: eq2.i2d }] })).data.r2e3s, 1);
  assert.equal((await call(env, p, 12104, { p2o3s: 0 })).data.r2e3s, 1);
  // Lock prevents smelt 12107
  const backEq = ensureCore(env.store.getPlayer(p.id), config).core.bag.items.find((it) => it.b2a3se_id === 33200101);
  assert.equal((await call(env, p, 12106, { i2t3em_id: backEq.i2d, i2s3_lock: 1 })).data.r2e3s, 1);
  assert.equal((await call(env, p, 12107, { i2t3em_list: [{ i2t3em_id: backEq.i2d }] })).data.r2e3s, 0);
  assert.equal((await call(env, p, 12106, { i2t3em_id: backEq.i2d, i2s3_lock: 0 })).data.r2e3s, 1);
  assert.equal((await call(env, p, 12107, { i2t3em_list: [{ i2t3em_id: backEq.i2d }] })).data.r2e3s, 1);
  const slot1 = (await call(env, p, 12100)).data.p2o3s_list.find((x) => x.p2o3s === 1);
  assert.equal(slot1.p2o3s_level, 1);
  assert.equal(slot1.f2i3re_small_level, 1);

  // Trial heroes 12110 / 12112 / 12114 / 12113
  const tr = (await call(env, p, 12110, { base_id: 115010 })).data;
  assert.equal(tr.trial_list.length, 1);
  assert.equal((await call(env, p, 12112, { base_id: 115010, normal_id: hMain.i2d })).data.code, 1);
  assert.equal((await call(env, p, 12114, { base_id: 115010, normal_id: hMain.i2d })).data.l2i3st[0].s2t3ar, 16);
  assert.equal((await call(env, p, 12113, { base_id: 115010 })).data.code, 1);

  // God hall 12201 + 12200 push
  const gh = await call(env, p, 12201, { b2a3se_id: 505010, s2e3lect_list: [{ c2o3st_id: hFodder.i2d }, { c2o3st_id: core.heroes.list[0].i2d }] });
  assert.equal(gh.data.r2e3s, 1);
  assert.ok(gh.all.some((m) => m.id === 12200));

  // Yinghun 12210 -> 12211 -> 12212
  assert.equal((await call(env, p, 12210, { i2d: hMain.i2d })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12211, { i2d: hMain.i2d })).data.c2o3de, 1);
  assert.equal((await call(env, p, 12212, { i2d: hMain.i2d })).data.c2o3de, 1);

  // Restart persistence verification with brand-new store & dispatcher
  const env2 = await openEnv(dataDir);
  const p2 = env2.store.getPlayer(p.id);
  const slot1Reload = (await call(env2, p2, 12100)).data.p2o3s_list.find((x) => x.p2o3s === 1);
  assert.equal(slot1Reload.p2o3s_level, 1);
  assert.equal(slot1Reload.f2i3re_small_level, 1);
  const hReload = ensureCore(env2.store.getPlayer(p.id), config).core.heroes.list.find((h) => h.i2d === hMain.i2d);
  assert.equal(hReload.y2h3_active, 1);
  assert.equal(hReload.y2h3_level, 2);
  assert.equal(hReload.y2h3_star, 1);
  assert.equal(env2.store.getPlayer(p.id).state.heroExt.godHall["505010"], 1);
});
