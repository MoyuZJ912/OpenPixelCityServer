import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildCSFrame,
  buildSCFrame,
  decodeFields,
  encodeFields,
  loadProtocol,
  parseCSFrame,
  parseSCFrame,
} from "../../src/codec/index.js";
import { loadConfigs } from "../../src/config/index.js";
import { createStore } from "../../src/storage/index.js";
import { createDispatcher, defaultForFields } from "../../src/systems/dispatch.js";
import { createSessionHub } from "../../src/ws/hub.js";
import { createScheduler } from "../../src/systems/scheduler.js";
import { addBagItem, addCurrency, bagCount, ensureCore, getCurrency } from "../../src/systems/core/state.js";
import army from "../../src/systems/guildwar/army.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(HERE, "../../..");
const GAME_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(PROJECT_ROOT, ".."));
const PROTO_PATH = path.resolve(GAME_ROOT, "_meta/xkpro.decoded.json");

const protocol = loadProtocol(PROTO_PATH);
const config = await loadConfigs(GAME_ROOT);
const manifestIds = [13002,13200,13201,13202,13203,13204,13205,15309,15322,15326,15334,15339,15352,15360,15361,15364,15365,15366,15367,15369,15373,15374,15375,15376,15390,15391,15392,15393,15400,15401,15404,15413,15420,15421,15422,15423,15424,15425,15426,15427,15428,15429,15430,15435,15436,15437,15438,15439,15440,15441,15442,15443,15444,15652,15653,15654,15655,15656,15657,15658,15659,15660,15662,15663,15664,15674,15677,15679,22800,22801,22802,22803,22804,22805,22806,22807,22809];
const ADDED_153XX_IDS = [
  15314, 15315, 15316, 15320, 15343, 15344, 15345, 15347, 15348, 15349,
  15350, 15351, 15368, 15370, 15371, 15372, 15379, 15380, 15381, 15382,
  15383, 15384, 15385, 15386, 15387, 15388, 15389, 15394, 15395, 15396,
  15397, 15398,
];
const ALL_ARMY_IDS = [...manifestIds, ...ADDED_153XX_IDS];
const SOCIAL_PATH = path.resolve(PROJECT_ROOT, "private-server/src/systems/social/index.js");
const socialRegisteredIds = new Set(
  [...fs.readFileSync(SOCIAL_PATH, "utf8").matchAll(/\badd\(\s*(\d+)/g)].map((m) => Number(m[1])),
);

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-army-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function openEnv(dataDir, opts = {}) {
  const store = createStore({ dataDir, log: () => {} });
  const hub = opts.hub || createSessionHub({ protocol, store, log: () => {} });
  const scheduler = opts.scheduler || createScheduler({ log: () => {}, ctx: { store, config, protocol, hub } });
  const dispatch = createDispatcher({ protocol, store, config, hub, scheduler, log: () => {} });
  const registered = await army.register(dispatch, { protocol, store, config, hub, scheduler, log: () => {} });
  return { store, hub, scheduler, dispatch, registered };
}

function seedSocialGuild(store, p1, p2) {
  const acc = store.getOrCreateAccount("__xk_social_system__", { system: "social" });
  const nowSec = Math.floor(Date.now() / 1000);
  acc.xkSocialDb = {
    version: 1,
    nextGuildId: 2,
    nextMessageId: 1,
    guilds: {
      1: {
        id: 1,
        name: "星辰军团",
        board: "公告",
        notice: "",
        banner: "",
        leaderId: p1.id,
        leaderName: p1.name,
        leaderLev: p1.level,
        level: 3,
        exp: 12000,
        flagId: 2,
        joinType: 1,
        joinLev: 1,
        maxMembers: 30,
        createdAt: nowSec - 3600,
        donations: 1000,
        donateCount: 50,
        fc: 50000,
        members: [
          { playerId: p1.id, post: 100, joinTime: nowSec - 3600, value: 500, dailyValue: 100, donateTimes: 10, donateSec: nowSec - 100, weekVal: 500 },
          { playerId: p2.id, post: 10, joinTime: nowSec - 1800, value: 200, dailyValue: 50, donateTimes: 5, donateSec: nowSec - 200, weekVal: 200 },
        ],
        applications: [],
        logs: [],
        claims: [],
        mails: [{ title: "old", content: "hi", time: nowSec - 500 }],
      },
    },
    players: {
      [String(p1.id)]: { n2a3me: p1.name, s2e3x: 1, l2e3vel: p1.level, f2c: 20000 },
      [String(p2.id)]: { n2a3me: p2.name, s2e3x: 0, l2e3vel: p2.level, f2c: 10000 },
    },
    messages: [],
    reports: [],
    feedbacks: [],
  };
  store.saveAccount(acc);

  for (const p of [p1, p2]) {
    p.state = p.state || {};
    p.state.social = { guildId: 1, guildName: "星辰军团" };
    store.savePlayer(p);
  }
}

function makeClient(store, player) {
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

function validateSent(raw) {
  const out = [];
  for (const msg of raw) {
    const fields = protocol.s1toc2.get(msg.id);
    assert.ok(fields, `handler ${msg.id} has S→C schema`);
    let bytes;
    assert.doesNotThrow(() => {
      bytes = encodeFields(fields, msg.data);
    }, `SC encode failed for ${msg.id}: ${JSON.stringify(msg.data)}`);
    const frame = buildSCFrame(msg.id, bytes, 22);
    const parsed = parseSCFrame(frame, 22);
    assert.ok(parsed && parsed.id === msg.id, `SC frame parse failed for ${msg.id}`);
    const decoded = decodeFields(fields, parsed.codec);
    out.push({ id: msg.id, data: msg.data, decoded });
  }
  return out;
}

async function call(env, client, id, input = {}, opts = {}) {
  const cFields = protocol.c1tos2.get(id);
  assert.ok(cFields, `protocol ${id} has C→S schema`);
  const full = { ...defaultForFields(cFields, 0), ...input };
  const cBytes = encodeFields(cFields, full);
  const csFrame = buildCSFrame(id, cBytes, 22, 39);
  const parsed = parseCSFrame(csFrame, 22);
  assert.ok(parsed && parsed.id === id, `CS frame roundtrip failed for ${id}`);
  assert.equal(parsed.seq, 39);
  const decodedInput = decodeFields(cFields, parsed.payload);
  client.sent = [];
  client.player = env.store.getPlayer(client.playerId);
  await env.dispatch.invoke(client, id, decodedInput, opts);
  return validateSent(client.sent);
}

test("army.register covers 77 manifest + 32 added 153xx IDs (109 total) with zero social collisions", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  assert.equal(manifestIds.length, 77);
  assert.equal(ADDED_153XX_IDS.length, 32);
  assert.equal(ALL_ARMY_IDS.length, 109);
  assert.equal(new Set(ALL_ARMY_IDS).size, 109);
  assert.equal(env.registered, 109);

  const overlap = ALL_ARMY_IDS.filter((id) => socialRegisteredIds.has(id));
  assert.deepEqual(overlap, [], `army collides with social/index.js: ${overlap.join(", ")}`);

  let implCount = 0;
  let partialCount = 0;
  for (const id of ALL_ARMY_IDS) {
    assert.ok(env.dispatch.handlers.has(id), `missing handler for ${id}`);
    const meta = env.dispatch.metas.get(id);
    assert.equal(meta.path, "systems/guildwar/army.js");
    assert.ok(meta.status === "implemented" || meta.status === "partial");
    if (meta.status === "implemented") implCount++;
    else partialCount++;
  }
  assert.equal(implCount, 109, `expected 109 implemented handlers, got ${implCount}`);
  assert.equal(partialCount, 0, `expected 0 partial handlers, got ${partialCount}`);
  assert.equal(env.dispatch.metas.get(15369).status, "implemented");
});

test("full stateful round-trip across all 109 army IDs + edge cases + restart persistence", async (t) => {
  const dir = makeTempDir(t);
  let env = await openEnv(dir);

  env.store.getOrCreateAccount("u1", { channel: "local" });
  env.store.getOrCreateAccount("u2", { channel: "local" });
  const p1 = env.store.createPlayer("u1", { name: "团长", sex: 1 });
  const p2 = env.store.createPlayer("u2", { name: "成员", sex: 0 });
  p1.level = 60;
  p2.level = 45;
  {
    const c1 = ensureCore(p1, config).core;
    const c2 = ensureCore(p2, config).core;
    c1.f2c = 45000;
    c2.f2c = 12000;
    addCurrency(c1, "g2o3ld", 20000);
    addCurrency(c2, "g2o3ld", 10000);
    addBagItem(c1, 20140101, 200, config); // tech culture item
    addBagItem(c1, 20140102, 200, config); // tech step-up item
    addBagItem(c1, 140010301, 5, config); // blue life jade
    addBagItem(c1, 140010302, 3, config); // blue atk jade
  }
  env.store.savePlayer(p1);
  env.store.savePlayer(p2);
  seedSocialGuild(env.store, p1, p2);
  const socialBefore = JSON.stringify(env.store.getAccount("__xk_social_system__").xkSocialDb);

  const c1 = makeClient(env.store, p1);
  const c2 = makeClient(env.store, p2);
  const seenIds = new Set();
  const track = (msgs) => {
    for (const m of msgs) seenIds.add(m.id);
    return msgs;
  };
  const replyOf = (msgs, id) => msgs.find((m) => m.id === id)?.decoded;

  // --- Salary task & misc ---
  track(await call(env, c1, 13002));
  assert.equal(replyOf(track(await call(env, c1, 15309)), 15309).f2l3ag, 1);
  assert.equal(replyOf(track(await call(env, c1, 15309)), 15309).m2e3mbers.length, 2);
  assert.equal(replyOf(track(await call(env, c1, 15322)), 15322).c2o3unt, 1);
  assert.equal(replyOf(track(await call(env, c1, 15334, { t2i3tle: "集结", c2o3ntent: "晚8点开战" })), 15334).r2e3s, 1);
  assert.equal(replyOf(track(await call(env, c1, 15322)), 15322).c2o3unt, 2);
  // 2nd mail costs 50 gold
  const goldBeforeMail = getCurrency(ensureCore(env.store.getPlayer(p1.id), config).core, "g2o3ld");
  assert.equal(replyOf(track(await call(env, c1, 15334, { t2i3tle: "提醒", c2o3ntent: "记得捐献" })), 15334).r2e3s, 1);
  assert.equal(getCurrency(ensureCore(env.store.getPlayer(p1.id), config).core, "g2o3ld"), goldBeforeMail - 50);
  // Sacrifice box (donateCount=50, box 30 passes, box 70 fails, duplicate 30 fails)
  assert.equal(replyOf(track(await call(env, c1, 15326, { n2u3m: 30 })), 15326).r2e3s, 1);
  assert.equal(replyOf(track(await call(env, c1, 15326, { n2u3m: 30 })), 15326).r2e3s, 0);
  assert.equal(replyOf(track(await call(env, c1, 15326, { n2u3m: 70 })), 15326).r2e3s, 0);
  // Guild level reward (level=3)
  assert.equal(replyOf(track(await call(env, c1, 15339, { g2u3ild_lev: 2 })), 15339).r2e3s, 1);
  assert.equal(replyOf(track(await call(env, c1, 15339, { g2u3ild_lev: 2 })), 15339).r2e3s, 0);
  assert.equal(replyOf(track(await call(env, c1, 15339, { g2u3ild_lev: 5 })), 15339).r2e3s, 0);
  // 15352 (no S→C schema) & 15369 & 15413
  assert.equal((await call(env, c1, 15352)).length, 0);
  seenIds.add(15352);
  track(await call(env, c1, 15369));
  assert.equal(replyOf(track(await call(env, c1, 15413)), 15413).c2o3de, 1);

  // --- Guild Bargain (13200-13205) ---
  const bShop = replyOf(track(await call(env, c1, 13204)), 13204).shop_id;
  assert.ok(bShop > 0);
  const bInfo0 = replyOf(track(await call(env, c1, 13200, { shop_id: bShop })), 13200);
  assert.ok(bInfo0.price > 0);
  const bNo0 = replyOf(track(await call(env, c1, 13203)), 13203);
  assert.equal(bNo0.no_bargain_player.length, 2);
  const bSlash = replyOf(track(await call(env, c1, 13201, { shop_id: bShop })), 13201);
  assert.equal(bSlash.code, 1);
  assert.ok(bSlash.bargain_price > 0);
  assert.equal(replyOf(track(await call(env, c1, 13201, { shop_id: bShop })), 13201).code, 0);
  assert.equal(replyOf(track(await call(env, c1, 13203)), 13203).no_bargain_player.length, 1);
  const goldBeforeBuy = getCurrency(ensureCore(env.store.getPlayer(p1.id), config).core, "g2o3ld");
  const bBuy = replyOf(track(await call(env, c1, 13202, { shop_id: bShop })), 13202);
  assert.equal(bBuy.code, 1);
  assert.equal(bBuy.state, 2);
  assert.equal(
    getCurrency(ensureCore(env.store.getPlayer(p1.id), config).core, "g2o3ld"),
    goldBeforeBuy - (bInfo0.price - bSlash.bargain_price),
  );
  assert.equal(replyOf(track(await call(env, c1, 13202, { shop_id: bShop })), 13202).code, 0);
  // Trying another shop_id on the same day must NOT reset daily slash/buy limits
  assert.equal(replyOf(track(await call(env, c1, 13201, { shop_id: bShop + 1 })), 13201).code, 0);
  assert.equal(replyOf(track(await call(env, c1, 13202, { shop_id: bShop + 1 })), 13202).code, 0);
  assert.equal(replyOf(track(await call(env, c1, 13205)), 13205).code, 1);

  // --- Guild Dungeon (15360, 15361, 15364, 15365, 15366, 15367) ---
  const d0 = replyOf(track(await call(env, c1, 15360)), 15360);
  assert.equal(d0.c2u3r_id, 1);
  assert.equal(replyOf(track(await call(env, c1, 15361, { i2d: 1 })), 15361).c2o3de, 1);
  assert.equal(replyOf(track(await call(env, c1, 15364)), 15364).c2o3de, 1);
  // Used 2 free times, buy 1 more
  assert.equal(replyOf(track(await call(env, c1, 15365)), 15365).c2o3de, 1);
  assert.equal(replyOf(track(await call(env, c1, 15361, { i2d: 2 })), 15361).c2o3de, 1);
  const d1 = replyOf(track(await call(env, c1, 15360)), 15360);
  assert.ok(d1.c2u3r_id >= 2, `stage should advance after kill, got ${d1.c2u3r_id}`);
  assert.equal(replyOf(track(await call(env, c1, 15366, { i2d: 1 })), 15366).c2o3de, 1);
  assert.equal(replyOf(track(await call(env, c1, 15366, { i2d: 1 })), 15366).c2o3de, 0);
  assert.ok(replyOf(track(await call(env, c1, 15367)), 15367).p2a3ss_log.length >= 1);

  // --- Guild Tech (15373-15376, 15390-15393) ---
  track(await call(env, c1, 15373));
  assert.equal(replyOf(await call(env, c1, 15375, { k2j3_id: 1, t2y3pe: 1, n2u3m: -5 }), 15375).r2e3s, 0);
  const cultMsgs = track(await call(env, c1, 15375, { k2j3_id: 1, t2y3pe: 2, n2u3m: 100 }));
  assert.equal(replyOf(cultMsgs, 15375).r2e3s, 1);
  assert.ok(replyOf(cultMsgs, 15374).c2u3lture >= 100000);
  const stepMsgs = track(await call(env, c1, 15376, { k2j3_id: 1 }));
  assert.equal(replyOf(stepMsgs, 15376).r2e3s, 1);
  assert.equal(replyOf(track(await call(env, c1, 15374, { k2j3_id: 1 })), 15374).s2t3ep, 1);
  const eq1 = replyOf(track(await call(env, c1, 15390, { k2j3_id: 1, s2t3ar: 1 })), 15390);
  assert.equal(eq1.r2e3s, 1);
  assert.equal(replyOf(track(await call(env, c1, 15391, { k2j3_id: 1, i2d: eq1.i2d })), 15391).r2e3s, 1);
  const eq2 = replyOf(track(await call(env, c1, 15390, { k2j3_id: 1, s2t3ar: 1 })), 15390);
  assert.equal(eq2.r2e3s, 1);
  const wash = replyOf(track(await call(env, c1, 15393, { k2j3_id: 1, i2d: eq2.i2d, p2o3s: 1, t2a3rget_pos: 1 })), 15393);
  assert.equal(wash.r2e3s, 1);
  const dec = replyOf(track(await call(env, c1, 15392, { k2j3_id: 1, i2d3s: [{ i2d: eq2.i2d }] })), 15392);
  assert.equal(dec.r2e3s, 1);

  // --- Guild Medals (15400, 15401, 15404) ---
  const medals = replyOf(track(await call(env, c1, 15400)), 15400);
  assert.ok(medals.l2i3st.length >= 1);
  assert.equal(replyOf(track(await call(env, c1, 15401, { m2e3dal_id: 1 })), 15401).l2i3st.length, 2);
  track(await call(env, c1, 15404, { i2d: 1 }));

  // --- Guild Jade (22800-22807, 22809) ---
  const c1BagBefore = ensureCore(env.store.getPlayer(p1.id), config).core;
  const blueJadeItem = c1BagBefore.bag.items.find((it) => it.b2a3se_id === 140010301);
  const blueAtkItem = c1BagBefore.bag.items.find((it) => it.b2a3se_id === 140010302);
  assert.ok(blueJadeItem && blueAtkItem);
  assert.equal(replyOf(track(await call(env, c1, 22802, { j2a3de_id: 1, p2o3s: 1, i2t3em_id: blueJadeItem.i2d })), 22802).r2e3s, 1);
  assert.equal(bagCount(ensureCore(env.store.getPlayer(p1.id), config).core, 140010301), 4);
  track(await call(env, c1, 22800));
  assert.equal(replyOf(track(await call(env, c1, 22801, { j2a3de_id: 1 })), 22801).p2o3s_list.length, 1);
  const preview = replyOf(track(await call(env, c1, 22807, { j2a3de_id: 1 })), 22807);
  assert.ok(preview.g2a3in_list.length >= 1);
  assert.equal(replyOf(track(await call(env, c1, 22809, { j2a3de_id: 1 })), 22809).r2e3s, 1);
  assert.equal(replyOf(track(await call(env, c1, 22803, { j2a3de_id: 1, p2o3s: 1 })), 22803).r2e3s, 1);
  const atkNow = ensureCore(env.store.getPlayer(p1.id), config).core.bag.items.find((it) => it.b2a3se_id === 140010302);
  assert.equal(replyOf(track(await call(env, c1, 22804, { j2a3de_id: 1, p2o3s_list: [{ p2o3s: 2, i2t3em_id: atkNow.i2d }] })), 22804).r2e3s, 1);
  assert.equal(replyOf(track(await call(env, c1, 22806, { j2a3de_id: 1, p2o3s: 2, i2t3em_id: 140010302 })), 22806).r2e3s, 1);
  assert.equal(replyOf(track(await call(env, c1, 22805, { j2a3de_id: 1 })), 22805).r2e3s, 1);

  // --- Guild Escort (15420-15430) ---
  track(await call(env, c1, 15420));
  assert.equal(replyOf(track(await call(env, c1, 15424)), 15424).c2o3de, 1);
  assert.equal(replyOf(track(await call(env, c1, 15424)), 15424).c2o3de, 0);
  assert.equal(replyOf(track(await call(env, c1, 15421)), 15421).m2e3mber_list.length, 1);
  assert.equal(replyOf(track(await call(env, c1, 15425)), 15425).c2o3de, 1);
  assert.equal(replyOf(track(await call(env, c1, 15426)), 15426).m2e3mber_list.length, 1);
  assert.equal(replyOf(track(await call(env, c1, 15427, { g2o3ods_type: 2, n2u3m: 2, t2a3r_id: 1 })), 15427).c2o3de, 1);
  assert.equal(replyOf(await call(env, c1, 15427, { g2o3ods_type: 9, n2u3m: 1, t2a3r_id: 1 }), 15427).c2o3de, 0);
  assert.equal(replyOf(await call(env, c1, 15427, { g2o3ods_type: 2, n2u3m: -1, t2a3r_id: 1 }), 15427).c2o3de, 0);
  assert.equal(replyOf(track(await call(env, c1, 15428)), 15428).c2o3de, 1);
  const eTrack0 = replyOf(track(await call(env, c1, 15422)), 15422);
  const baseDist = eTrack0.e2s3cort_list[0].d2i3stance;
  // Simulate 10 seconds elapsed since last escort tick
  const armyAccTick = env.store.getAccount("__xk_army_ext_system__");
  armyAccTick.armyExtDb.escort.lastTickSec -= 10;
  env.store.saveAccount(armyAccTick);
  const eTrack1 = replyOf(await call(env, c1, 15422), 15422);
  assert.ok(eTrack1.e2s3cort_list[0].d2i3stance > baseDist, "escort distance should advance over elapsed time");
  const eRank = replyOf(track(await call(env, c1, 15423)), 15423);
  assert.ok(eRank.m2y3_distance >= 1000);
  assert.ok(replyOf(track(await call(env, c1, 15429)), 15429).e2v3ent_list.length >= 1);
  assert.equal(replyOf(track(await call(env, c1, 15430)), 15430).r2a3nk, 1);

  // --- Guild Hero Aid (15435-15444) ---
  const hero1 = ensureCore(env.store.getPlayer(p1.id), config).core.heroes.list[0];
  assert.ok(hero1);
  assert.equal(replyOf(track(await call(env, c1, 15437, { aid_list: [{ hero_id: hero1.i2d, pos: 1 }] })), 15437).c2o3de, 1);
  const pool = replyOf(track(await call(env, c2, 15438, { p_type: 1 })), 15438);
  assert.equal(pool.apply_list.length, 1);
  assert.equal(replyOf(track(await call(env, c2, 15439, { p_type: 1, p_id: p1.id, pos: 1 })), 15439).c2o3de, 1);
  // Cannot borrow own hero or non-guild member
  assert.equal(replyOf(await call(env, c1, 15439, { p_type: 1, p_id: p1.id, pos: 1 }), 15439).c2o3de, 0);
  assert.equal(replyOf(await call(env, c2, 15439, { p_type: 1, p_id: 987654, pos: 1 }), 15439).c2o3de, 0);
  assert.equal(replyOf(track(await call(env, c1, 15435)), 15435).apply_list.length, 1);
  assert.equal(replyOf(track(await call(env, c1, 15436, { p_id: p2.id, pos: 1, p_type: 1, status: 1 })), 15436).c2o3de, 1);
  // Duplicate approve must be idempotent (no double times or duplicate logs)
  assert.equal(replyOf(await call(env, c1, 15436, { p_id: p2.id, pos: 1, p_type: 1, status: 1 }), 15436).c2o3de, 0);
  assert.equal(replyOf(track(await call(env, c1, 15444, { pos: 1 })), 15444).log_list.length, 1);
  // Liking invalid target must not consume daily like
  assert.equal(replyOf(await call(env, c2, 15441, { p_id: 987654, p_type: 1 }), 15441).c2o3de, 0);
  assert.equal(replyOf(track(await call(env, c2, 15441, { p_id: p1.id, p_type: 1 })), 15441).c2o3de, 1);
  assert.equal(replyOf(track(await call(env, c2, 15441, { p_id: p1.id, p_type: 1 })), 15441).c2o3de, 0);
  assert.equal(replyOf(track(await call(env, c1, 15443, { auto_list: [{ p_id: p2.id, status: 1 }] })), 15443).c2o3de, 1);
  assert.equal(replyOf(track(await call(env, c1, 15442)), 15442).auto_list.length, 2);
  assert.equal(replyOf(track(await call(env, c2, 15440, { p_type: 1, p_id: p1.id, pos: 1 })), 15440).c2o3de, 1);

  // --- Guild City War (15652-15660, 15662-15664, 15674, 15677, 15679) ---
  assert.equal(replyOf(track(await call(env, c1, 15656)), 15656).r2e3s, 1);
  assert.equal(replyOf(track(await call(env, c2, 15656)), 15656).r2e3s, 1);
  assert.equal(replyOf(track(await call(env, c1, 15657, { s2t3art_pos: 101, t2a3r_pos: 1 })), 15657).r2e3s, 1);
  assert.equal(replyOf(track(await call(env, c1, 15658)), 15658).r2e3s, 1);
  // 同军团不可互相攻击
  assert.equal(replyOf(await call(env, c1, 15660, { t2a3r_id: p2.id }), 15660).r2e3s, 0);
  // 切换 p2 为敌对军团后再测试 15660 战斗与战报
  const gCity = env.store.getAccount("__xk_army_ext_system__").armyExtDb.gwarCity;
  const savedP2Gid = gCity.players[String(p2.id)].guildId;
  gCity.players[String(p2.id)].guildId = savedP2Gid + 999;
  env.store.saveAccount(env.store.getAccount("__xk_army_ext_system__"));
  assert.equal(replyOf(track(await call(env, c1, 15660, { t2a3r_id: p2.id })), 15660).r2e3s, 1);
  gCity.players[String(p2.id)].guildId = savedP2Gid;
  env.store.saveAccount(env.store.getAccount("__xk_army_ext_system__"));
  const c1Logs = replyOf(track(await call(env, c1, 15653)), 15653);
  assert.equal(c1Logs.a2k3t_list.length, 1);
  assert.equal(c1Logs.d2e3f_list.length, 0);
  const c2Logs = replyOf(await call(env, c2, 15653), 15653);
  assert.equal(c2Logs.a2k3t_list.length, 0);
  assert.equal(c2Logs.d2e3f_list.length, 1);
  // battle_win_score = 10 from guild_war_cfg[1]
  assert.equal(replyOf(await call(env, c1, 15652), 15652).s2e3lf_score, 10);
  assert.equal(replyOf(track(await call(env, c1, 15662, { p2o3s: 1 })), 15662).r2e3s, 1);
  // point_2 = 100 from guild_war_cfg[3][1]
  assert.equal(replyOf(await call(env, c1, 15652), 15652).s2e3lf_score, 110);
  assert.equal(replyOf(track(await call(env, c1, 15674, { p2o3s: 1 })), 15674).g2u3ild_id, "0~1");
  track(await call(env, c1, 15663));
  assert.equal(replyOf(track(await call(env, c1, 15664, { i2d: 1 })), 15664).r2e3s, 1);
  assert.equal(replyOf(track(await call(env, c1, 15664, { i2d: 1 })), 15664).r2e3s, 0);
  const rankRes = replyOf(track(await call(env, c1, 15652)), 15652);
  assert.equal(rankRes.s2e3lf_rank, 1);
  assert.equal(rankRes.s2e3lf_score, 110);
  assert.equal(replyOf(track(await call(env, c1, 15654)), 15654).l2i3st.length, 2);
  assert.ok(replyOf(track(await call(env, c1, 15655)), 15655).l2i3st.length >= 13);
  assert.ok(replyOf(track(await call(env, c1, 15677)), 15677).c2i3ty_list.length >= 1);
  assert.ok(replyOf(track(await call(env, c1, 15679)), 15679).c2i3ty_list.length >= 1);
  assert.equal(replyOf(track(await call(env, c1, 15659)), 15659).r2e3s, 1);

  // --- Added 32 153xx handlers (sync snapshots, dungeon pool/rank/MVP, boss season, tasks & hurt targets) ---
  assert.equal(replyOf(track(await call(env, c1, 15314)), 15314).c2o3ntent, "公告");
  assert.equal(replyOf(track(await call(env, c1, 15315)), 15315).r2e3s, 1);
  assert.equal(replyOf(track(await call(env, c1, 15316)), 15316).r2e3s, 1);
  assert.equal(replyOf(track(await call(env, c1, 15320, { c2o3unt: 2 })), 15320).c2o3unt, 3);
  assert.equal(replyOf(track(await call(env, c1, 15343)), 15343).n2a3me, "星辰军团");
  assert.equal(replyOf(track(await call(env, c1, 15344)), 15344).b2o3ard, "公告");
  assert.equal(replyOf(track(await call(env, c1, 15345)), 15345).l2e3ader_id, `0~${p1.id}`);
  assert.equal(replyOf(track(await call(env, c1, 15347)), 15347).j2o3in_type, 1);
  assert.equal(replyOf(track(await call(env, c1, 15348)), 15348).f2c, "0~57000");
  assert.equal(replyOf(track(await call(env, c1, 15349)), 15349).f2l3ag_id, 2);
  assert.ok(replyOf(track(await call(env, c1, 15350)), 15350).a2c3tive >= 50);
  assert.equal(replyOf(track(await call(env, c1, 15351)), 15351).g2u3ild_id, "0~1");
  track(await call(env, c1, 15379));
  seenIds.add(15379);

  // Dungeon stage rank, pool pick (idempotent), overview/MVP
  assert.ok(replyOf(track(await call(env, c1, 15368, { i2d: 1 })), 15368).r2a3nk_list.length >= 1);
  const poolInfo = replyOf(track(await call(env, c1, 15370)), 15370);
  assert.equal(poolInfo.p2o3ols.length, 6);
  assert.equal(poolInfo.g2a3in_state, 0);
  assert.equal(replyOf(track(await call(env, c1, 15371, { p2o3s: 1 })), 15371).r2e3s, 1);
  assert.equal(replyOf(await call(env, c1, 15371, { p2o3s: 1 }), 15371).r2e3s, 0);
  assert.equal(replyOf(await call(env, c2, 15371, { p2o3s: 1 }), 15371).r2e3s, 0);
  assert.equal(replyOf(await call(env, c2, 15371, { p2o3s: 2 }), 15371).r2e3s, 1);
  assert.equal(replyOf(await call(env, c1, 15370), 15370).g2a3in_state, 1);
  assert.ok(replyOf(track(await call(env, c1, 15372)), 15372).m2v3p_list.length >= 1);

  // Boss season, challenge, snatch, buy snatch count, logs
  const s0 = replyOf(track(await call(env, c1, 15380)), 15380);
  assert.ok(s0.b2o3ss_list.length >= 1);
  assert.ok(s0.s2n3atch_count >= 3);
  track(await call(env, c2, 15380));
  const bossChal = track(await call(env, c1, 15383, { b2o3ss_id: 1 }));
  assert.equal(replyOf(bossChal, 15383).r2e3s, 1);
  assert.ok(replyOf(bossChal, 15386).s2c3ore > 0);
  assert.equal(replyOf(await call(env, c2, 15383, { b2o3ss_id: 1 }), 15383).r2e3s, 1);
  assert.ok(replyOf(track(await call(env, c1, 15381)), 15381).r2a3nk_list.length >= 1);
  assert.equal(replyOf(track(await call(env, c1, 15382)), 15382).r2a3nk_list.length, 2);
  assert.equal(replyOf(track(await call(env, c1, 15384)), 15384).s2n3atch_list.length, 1);
  const snatchMsgs = track(await call(env, c1, 15385, { p2l3ayer_id: p2.id }));
  assert.equal(replyOf(snatchMsgs, 15385).r2e3s, 1);
  assert.equal(replyOf(snatchMsgs, 15387).r2e3sult, 1);
  assert.ok(replyOf(track(await call(env, c1, 15386)), 15386).s2c3ore > 0);
  assert.ok(replyOf(track(await call(env, c1, 15387)), 15387).s2n3atch_score > 0);
  const bossLogs = replyOf(track(await call(env, c1, 15388)), 15388);
  assert.equal(bossLogs.c2h3allenge_list.length, 1);
  assert.equal(bossLogs.s2n3atch_list.length, 1);
  const goldBeforeSnatchBuy = getCurrency(ensureCore(env.store.getPlayer(p1.id), config).core, "g2o3ld");
  assert.equal(replyOf(track(await call(env, c1, 15389)), 15389).r2e3s, 1);
  assert.equal(replyOf(await call(env, c1, 15389), 15389).r2e3s, 0);
  assert.equal(getCurrency(ensureCore(env.store.getPlayer(p1.id), config).core, "g2o3ld"), goldBeforeSnatchBuy - 50);

  // Boss tasks (15394-15396) & new boss hurt targets (15397-15398)
  assert.ok(replyOf(track(await call(env, c1, 15394)), 15394).p2r3ogress_list.length >= 1);
  assert.equal(replyOf(track(await call(env, c1, 15395, { i2d: 1 })), 15395).c2o3de, 1);
  assert.equal(replyOf(await call(env, c1, 15395, { i2d: 1 }), 15395).c2o3de, 0);
  assert.equal(replyOf(await call(env, c1, 15395, { i2d: 9 }), 15395).c2o3de, 1);
  assert.ok(replyOf(track(await call(env, c1, 15396)), 15396).p2r3ogress_list.length >= 1);
  const targets = replyOf(track(await call(env, c1, 15397)), 15397);
  assert.ok(targets.n2o3w_hurt >= 100000, `expected maxHurt >= 100000, got ${targets.n2o3w_hurt}`);
  const claimHurt = replyOf(track(await call(env, c1, 15398, { i2d3s: [{ i2d: 1 }, { i2d: 1 }] })), 15398);
  assert.equal(claimHurt.c2o3de, 1);
  assert.equal(claimHurt.i2d3s.length, 1);
  assert.equal(replyOf(await call(env, c1, 15398, { i2d3s: [{ i2d: 1 }] }), 15398).c2o3de, 0);

  // Ensure every single one of the 109 army IDs was round-tripped!
  const missing = ALL_ARMY_IDS.filter((id) => !seenIds.has(id));
  assert.deepEqual(missing, [], `untested protocol IDs: ${missing.join(", ")}`);

  // Ensure xkSocialDb was NEVER modified!
  const socialAfter = JSON.stringify(env.store.getAccount("__xk_social_system__").xkSocialDb);
  assert.equal(socialAfter, socialBefore, "army module must read xkSocialDb read-only");

  // --- Restart persistence test ---
  env.store.flush?.();
  env = await openEnv(dir);
  const c1r = makeClient(env.store, env.store.getPlayer(p1.id));
  const dAfter = replyOf(await call(env, c1r, 15360), 15360);
  assert.ok(dAfter.c2u3r_id >= 2);
  assert.equal(replyOf(await call(env, c1r, 15374, { k2j3_id: 1 }), 15374).s2t3ep, 1);
  assert.equal(replyOf(await call(env, c1r, 13200, { shop_id: bShop }), 13200).state, 2);
  assert.equal(replyOf(await call(env, c1r, 15423), 15423).m2y3_rank, 1);
  assert.equal(replyOf(await call(env, c1r, 15652), 15652).s2e3lf_rank, 1);
  assert.equal(replyOf(await call(env, c1r, 15370), 15370).g2a3in_state, 1);
  assert.equal(replyOf(await call(env, c1r, 15389), 15389).r2e3s, 0);
  assert.equal(replyOf(await call(env, c1r, 15398, { i2d3s: [{ i2d: 1 }] }), 15398).c2o3de, 0);
  assert.equal(replyOf(await call(env, c1r, 15397), 15397).t2a3rget_list[0].s2t3ate, 2);
});

test("removed player IDs, ms lastLoginAt conversion, and guild leave detection (15369)", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  env.store.getOrCreateAccount("u1", { channel: "local" });
  const p1 = env.store.createPlayer("u1", { name: "存活团长", sex: 1 });
  p1.level = 50;
  p1.lastLoginAt = Date.now();
  env.store.savePlayer(p1);

  // Seed guild containing: live p1, removed player 999999 (with social/index.js ms snapshot),
  // and orphaned player 888888 (no snapshot anywhere).
  const nowSec = Math.floor(Date.now() / 1000);
  const acc = env.store.getOrCreateAccount("__xk_social_system__", { system: "social" });
  acc.xkSocialDb = {
    version: 1,
    nextGuildId: 2,
    nextMessageId: 1,
    guilds: {
      1: {
        id: 1,
        name: "遗迹军团",
        board: "公告",
        leaderId: 999999,
        leaderName: "已删会长",
        leaderLev: 60,
        level: 2,
        exp: 1000,
        flagId: 1,
        joinType: 1,
        joinLev: 1,
        maxMembers: 30,
        createdAt: nowSec - 3600,
        donations: 100,
        donateCount: 10,
        fc: 1000,
        members: [
          null,
          { playerId: p1.id, post: 10, joinTime: nowSec - 100, value: 50, dailyValue: 10, donateTimes: 3, weekVal: 50 },
          { playerId: 999999, post: 100, joinTime: nowSec - 200, value: 80, dailyValue: 20, donateTimes: 5, weekVal: 80 },
          { playerId: 888888, post: 10, joinTime: nowSec - 300, value: 10, dailyValue: 0, donateTimes: 0, weekVal: 10 },
        ],
        applications: [],
        logs: [],
        claims: [],
        mails: [],
      },
    },
    players: {
      "999999": { id: 999999, name: "已删会长", sex: 1, level: 60, lastLoginAt: Date.now() - 5000 },
    },
    messages: [],
    reports: [],
    feedbacks: [],
  };
  env.store.saveAccount(acc);
  p1.state = { social: { guildId: 1, guildName: "遗迹军团" } };
  env.store.savePlayer(p1);

  const armyAcc = env.store.getOrCreateAccount("__xk_army_ext_system__", { system: "__xk_army_ext_system__" });
  armyAcc.armyExtDb = {
    version: 1,
    guilds: {
      "1": {
        day: new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10),
        mails: [],
        dungeon: {
          curId: 1,
          hp: 50000,
          maxHp: 100000,
          ranks: { "999999": { playerId: 999999, hurt: 30000 }, "888888": { playerId: 888888, hurt: 10000 } },
          stageRanks: { "1": { "999999": { playerId: 999999, hurt: 30000 }, "888888": { playerId: 888888, hurt: 10000 } } },
          passLog: [],
          firstHit: {},
          pool: { day: "", stageId: 1, overTime: 0, slots: [], claimedBy: {} },
        },
        aid: { requests: [], likes: {}, autoList: {} },
        medalClaims: {},
      },
    },
    bossSeason: {
      day: new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10),
      week: "",
      seasonId: 1,
      guilds: {},
      players: {
        "999999": { id: 999999, name: "已删会长", level: 60, fc: 30000, guildId: 1, score: 500 },
        "888888": { id: 888888, guildId: 1, score: 100 },
      },
      nextReplayId: 1,
      nextRecordId: 1,
    },
    escort: { day: "", stage: 2, startSec: 0, lastTickSec: 0, guilds: {}, events: [], nextEventId: 1 },
    gwarCity: { day: "", points: {}, players: {}, atkLogs: [], defLogs: [], cities: {}, nextRecordId: 1 },
  };
  env.store.saveAccount(armyAcc);

  const c1 = makeClient(env.store, p1);
  const memReply = (await call(env, c1, 15309)).find((m) => m.id === 15309).decoded;
  assert.equal(memReply.m2e3mbers.length, 3);
  for (const m of memReply.m2e3mbers) {
    assert.ok(m.l2a3st_login > 0 && m.l2a3st_login < 2500000000, `lastLogin must be epoch seconds, got ${m.l2a3st_login}`);
  }
  const ghost = memReply.m2e3mbers.find((m) => m.p2l3ayer_id === "0~999999");
  const orphan = memReply.m2e3mbers.find((m) => m.p2l3ayer_id === "0~888888");
  assert.equal(ghost.n2a3me, "已删会长");
  assert.equal(ghost.l2e3v, 60);
  assert.equal(orphan.n2a3me, "玩家888888");

  assert.equal((await call(env, c1, 15345)).find((m) => m.id === 15345).decoded.l2e3ader_name, "已删会长");
  assert.equal((await call(env, c1, 15360)).find((m) => m.id === 15360).decoded.r2a3nk_list.length, 2);
  assert.equal((await call(env, c1, 15368, { i2d: 1 })).find((m) => m.id === 15368).decoded.r2a3nk_list.length, 2);
  assert.equal((await call(env, c1, 15372)).find((m) => m.id === 15372).decoded.m2v3p_list.length, 2);
  assert.equal((await call(env, c1, 15382)).find((m) => m.id === 15382).decoded.r2a3nk_list.length, 0); // week initialized freshly
  assert.equal((await call(env, c1, 15401, { m2e3dal_id: 1 })).find((m) => m.id === 15401).decoded.l2i3st.length, 3);
  assert.equal((await call(env, c1, 15438, { p_type: 1 })).find((m) => m.id === 15438).decoded.apply_list.length, 0);
  assert.equal((await call(env, c1, 15442)).find((m) => m.id === 15442).decoded.auto_list.length, 3);
  // 13002 has empty CS schema; wire call queries task 1 (daily login = 1)
  assert.equal((await call(env, c1, 13002)).find((m) => m.id === 13002).decoded.n2u3m, 1);
  // Direct task 2 query verifies social donateTimes (3) sync
  const directTask2 = env.dispatch.handlers.get(13002)({
    player: env.store.getPlayer(p1.id),
    store: env.store,
    config,
    data: { t2a3sk_id: 2 },
  });
  assert.equal(directTask2.n2u3m, 3);

  // Record membership via 15369, then remove player from guild and verify 15369 detects departure
  assert.equal((await call(env, c1, 15369)).find((m) => m.id === 15369).decoded.t2i3me, 0);
  const socialAcc = env.store.getAccount("__xk_social_system__");
  socialAcc.xkSocialDb.guilds[1].members = socialAcc.xkSocialDb.guilds[1].members.filter(
    (m) => m && m.playerId !== p1.id,
  );
  env.store.saveAccount(socialAcc);
  const p1Live = env.store.getPlayer(p1.id);
  p1Live.state.social.guildId = 0;
  env.store.savePlayer(p1Live);

  const leaveReply = (await call(env, c1, 15369)).find((m) => m.id === 15369).decoded;
  assert.ok(leaveReply.t2i3me > 0, "15369 should record departure time when guild disappears");
  assert.equal(leaveReply.t2y3pe, 1);
});

test("hub real-time pushes, simulateBattle integration, 15369 live watcher, and scheduler jobs", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  assert.ok(env.scheduler.listJobs().includes("army-daily-weekly-reset"), "army scheduler job must be registered");

  env.store.getOrCreateAccount("h1", { channel: "local" });
  env.store.getOrCreateAccount("h2", { channel: "local" });
  const p1 = env.store.createPlayer("h1", { name: "推送队长", sex: 1 });
  const p2 = env.store.createPlayer("h2", { name: "推送队员", sex: 0 });
  p1.level = 60;
  p2.level = 45;
  {
    const c1 = ensureCore(p1, config).core;
    const c2 = ensureCore(p2, config).core;
    c1.f2c = 50000;
    c2.f2c = 15000;
    addCurrency(c1, "g2o3ld", 10000);
    addCurrency(c2, "g2o3ld", 10000);
  }
  env.store.savePlayer(p1);
  env.store.savePlayer(p2);
  seedSocialGuild(env.store, p1, p2);

  const s1 = makeClient(env.store, p1);
  const s2 = makeClient(env.store, p2);
  env.hub.attach(s1);
  env.hub.attach(s2);

  const s2Pushes = [];
  const origS2Send = s2.send.bind(s2);
  s2.send = (id, data) => {
    validateSent([{ id, data }]);
    s2Pushes.push({ id, data });
    origS2Send(id, data);
  };

  // Bargain slash (13201) -> pushes 13200 to guildmate s2
  const bShop = (await call(env, s1, 13204)).find((m) => m.id === 13204).decoded.shop_id;
  await call(env, s1, 13201, { shop_id: bShop });
  assert.ok(s2Pushes.some((m) => m.id === 13200), "expected live 13200 push on bargain slash");

  // Guild mail (15334) -> pushes 15322 to guildmate s2
  s2Pushes.length = 0;
  await call(env, s1, 15334, { t2i3tle: "通知", c2o3ntent: "实时测试" });
  assert.ok(s2Pushes.some((m) => m.id === 15322 && m.data.c2o3unt >= 2), "expected live 15322 push on guild mail");

  // Dungeon challenge (15361) -> pushes 15360 to guildmate s2 + saves simulateBattle replay
  s2Pushes.length = 0;
  await call(env, s1, 15361, { i2d: 1 });
  assert.ok(s2Pushes.some((m) => m.id === 15360), "expected live 15360 push on dungeon hit");
  const p1AfterDgn = env.store.getPlayer(p1.id);
  assert.ok(Object.keys(p1AfterDgn.state.miscExt?.battle?.replays || {}).length >= 1, "expected dungeon replay saved");

  // Boss season challenge (15383) -> real simulateBattle o2b3jects/p2_3stat + live 15381 push
  await call(env, s1, 15380);
  await call(env, s2, 15380);
  s2Pushes.length = 0;
  const bossMsgs = await call(env, s1, 15383, { b2o3ss_id: 1 });
  const bossPush = bossMsgs.find((m) => m.id === 15386)?.decoded;
  assert.ok(bossPush.o2b3jects.length === 2, "15386 must include 2 battle objects");
  assert.ok(bossPush.o2b3jects[0].h2e3ros.length >= 1, "15386 must include real attacker heroes");
  assert.equal(bossPush.o2b3jects[1].h2e3ros[0].b2o3ss, 1, "15386 enemy[0] must be marked boss");
  assert.ok(bossPush.p2_3stat.length >= 2, "15386 must include real p2_3stat entries");
  assert.ok(s2Pushes.some((m) => m.id === 15381), "expected live 15381 guild rank push");

  // Snatch PvP (15385) -> real simulateBattle + defender receives live 15388 push
  s2Pushes.length = 0;
  const snatchMsgs = await call(env, s1, 15385, { p2l3ayer_id: p2.id });
  const snatchPush = snatchMsgs.find((m) => m.id === 15387)?.decoded;
  assert.ok(snatchPush.o2b3jects[0].h2e3ros.length >= 1 && snatchPush.o2b3jects[1].h2e3ros.length >= 1);
  assert.ok(snatchPush.p2_3stat.length >= 2);
  assert.ok(s2Pushes.some((m) => m.id === 15388), "expected defender live 15388 snatch log push");

  // Escort signup & attack robber push 15421 / 15422
  s2Pushes.length = 0;
  await call(env, s1, 15424);
  assert.ok(s2Pushes.some((m) => m.id === 15421), "expected live 15421 push on escort signup");
  s2Pushes.length = 0;
  await call(env, s1, 15428);
  assert.ok(s2Pushes.some((m) => m.id === 15422), "expected live 15422 push on robber attack");

  // City war enter/move/attack/occupy push 15654 / 15653 / 15674 / 15679
  await call(env, s2, 15656);
  s2Pushes.length = 0;
  await call(env, s1, 15656);
  assert.ok(s2Pushes.some((m) => m.id === 15654), "expected live 15654 push on enter city war");
  const gCity2 = env.store.getAccount("__xk_army_ext_system__").armyExtDb.gwarCity;
  const savedP2Gid2 = gCity2.players[String(p2.id)].guildId;
  gCity2.players[String(p2.id)].guildId = savedP2Gid2 + 999;
  env.store.saveAccount(env.store.getAccount("__xk_army_ext_system__"));
  s2Pushes.length = 0;
  await call(env, s1, 15660, { t2a3r_id: p2.id });
  gCity2.players[String(p2.id)].guildId = savedP2Gid2;
  env.store.saveAccount(env.store.getAccount("__xk_army_ext_system__"));
  assert.ok(s2Pushes.some((m) => m.id === 15653), "expected live 15653 defender log push");
  s2Pushes.length = 0;
  await call(env, s1, 15662, { p2o3s: 1 });
  assert.ok(s2Pushes.some((m) => m.id === 15674), "expected live 15674 point push");
  assert.ok(s2Pushes.some((m) => m.id === 15679), "expected live 15679 guild rank push");

  // Live 15369 push via scheduler watcher when player is kicked/leaves social guild
  await call(env, s2, 13002); // record lastKnownGuildId=1
  const socialAcc = env.store.getAccount("__xk_social_system__");
  socialAcc.xkSocialDb.guilds[1].members = socialAcc.xkSocialDb.guilds[1].members.filter((m) => m && m.playerId !== p2.id);
  env.store.saveAccount(socialAcc);
  const p2Live = env.store.getPlayer(p2.id);
  p2Live.state.social.guildId = 0;
  env.store.savePlayer(p2Live);
  s2Pushes.length = 0;
  await env.scheduler.runTick(Date.now());
  const push15369 = s2Pushes.find((m) => m.id === 15369);
  assert.ok(push15369, "expected live 15369 push from scheduler watcher on guild kick/leave");
  assert.equal(push15369.data.t2y3pe, 1);

  // Trigger daily reset & weekly settlement directly on scheduler jobs
  const futureDayMs = Date.now() + 8 * 86400 * 1000;
  s2Pushes.length = 0;
  await env.scheduler.runTick(futureDayMs);
  assert.ok(s2Pushes.some((m) => m.id === 13204), "expected 13204 broadcast on daily reset");
  const armyAcc = env.store.getAccount("__xk_army_ext_system__");
  assert.ok(armyAcc.armyExtDb.bossSeason.lastSettlement, "expected bossSeason lastSettlement recorded on weekly reset");
  assert.ok(armyAcc.armyExtDb.bossSeason.seasonId >= 2, "expected bossSeason seasonId incremented");
});
