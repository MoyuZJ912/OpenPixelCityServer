// Tests for social-ext (chat-ext / friend-ext / union-ext / fhall-ext / missing).
// Uses real protocol codec, real configs, temp dataDir store, dispatcher, and social.register (read-only interop).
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
import { ensureCore, addCurrency, getCurrency, addHeroByBase, addBagItem } from "../../src/systems/core/state.js";
import { ensureCityState } from "../../src/systems/core/city-logic.js";
import social from "../../src/systems/social/index.js";
import socialExt from "../../src/systems/social-ext/index.js";
import { createSessionHub } from "../../src/ws/hub.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(HERE, "../../../.."));
const PROTO_PATH = path.resolve(PROJECT_ROOT, "_meta/xkpro.decoded.json");

const ORIGINAL_78_IDS = [
  11608, 11609, 11615, 11618, 11619, 11634, 11635, 11640, 11641, 11642, 12044,
  13100, 13101, 13102, 13103, 13104, 13105, 13106, 13107, 13108, 13109, 13110, 13111, 13112,
  13113, 13114, 13115, 13116, 13117, 13118, 13119, 13120, 13121, 13122, 13123, 13124, 13125,
  13419, 13420, 13421, 13422, 13423, 13425, 13429, 13430, 13431,
  15001,
  15327, 15328, 15330, 15331, 15332, 15333, 15399,
  15445, 15446,
  22001, 22002, 22003, 22004, 22005, 22006, 22007, 22008, 22009, 22010, 22011, 22012, 22013,
  22015, 22016,
  22035, 22036, 22038, 22039, 22040, 22041, 22042,
];
const CS_ONLY_IDS = [11603, 11607];
const NEW_33_IDS = [
  11604, 11605, 11610, 11611, 11612, 11613, 11616, 11617, 11632, 11633,
  15020, 15022, 15023, 15024, 15025,
  20207,
  21605, 21608, 21611, 21612, 21613, 21615,
  21714,
  22000,
  22021, 22022, 22024, 22025, 22026, 22027,
  22100, 22102,
  23813,
];
const REGISTERED_IDS = [...ORIGINAL_78_IDS, ...CS_ONLY_IDS, ...NEW_33_IDS];
const SC_ROUNDTRIP_IDS = REGISTERED_IDS.filter((id) => !CS_ONLY_IDS.includes(id));

const protocol = loadProtocol(PROTO_PATH);
const config = await loadConfigs(PROJECT_ROOT);

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-social-ext-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function openEnv(dataDir, { withSocial = true, withHub = false } = {}) {
  const store = createStore({ dataDir, log: () => {} });
  const hub = withHub ? createSessionHub({ protocol, store, log: () => {} }) : undefined;
  const dispatch = createDispatcher({ protocol, store, config, hub, log: () => {} });
  if (withSocial) social.register(dispatch, { protocol, store, config, hub, log: () => {} });
  const count = await socialExt.register(dispatch, { protocol, store, config, hub, log: () => {} });
  return { store, dispatch, hub, count };
}

function addPlayer(env, uid, name, { diamonds = 5000, gold = 50000 } = {}) {
  env.store.getOrCreateAccount(uid, { channel: "local" });
  const p = env.store.createPlayer(uid, { name, sex: 1 });
  p.level = 20;
  const { core } = ensureCore(p, config);
  addCurrency(core, "g2o3ld", diamonds);
  addCurrency(core, "c2o3in", gold);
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

async function callRaw(env, player, id, reqData = {}) {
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

  const out = [];
  for (const msg of session.sent) {
    const sFields = protocol.s1toc2.get(msg.id);
    assert.ok(sFields, `missing s1toc2 schema for ${msg.id}`);
    const sBytes = encodeFields(sFields, msg.data);
    const scFrame = buildSCFrame(msg.id, sBytes);
    const parsedSc = parseSCFrame(scFrame);
    assert.equal(parsedSc.id, msg.id);
    out.push({ id: parsedSc.id, data: decodeFields(sFields, parsedSc.codec) });
  }
  return out;
}

async function call(env, player, id, reqData = {}) {
  const out = await callRaw(env, player, id, reqData);
  assert.ok(out.length >= 1, `expected response for ${id}`);
  return out.find((m) => m.id === id)?.data ?? out[out.length - 1].data;
}

function toId(v) {
  if (typeof v === "string" && v.includes("~")) {
    const [hi, lo] = v.split("~").map(Number);
    return hi * 4294967296 + lo;
  }
  return Number(v);
}

test("registers exactly 113 handlers with zero conflicts and round-trips all schemas", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  assert.equal(env.count, 113);

  let implCount = 0;
  let partialCount = 0;
  for (const id of REGISTERED_IDS) {
    const meta = env.dispatch.metas.get(id);
    assert.ok(meta, `handler ${id} must be registered`);
    assert.ok(meta.path.startsWith("systems/social-ext/"), `bad path for ${id}: ${meta.path}`);
    if (meta.status === "implemented") implCount++;
    else if (meta.status === "partial") partialCount++;
    else assert.fail(`unexpected status ${meta.status} for ${id}`);
  }
  assert.equal(implCount + partialCount, 113);
  assert.equal(partialCount, 8, `expected 8 partial handlers, got ${partialCount}`);
  assert.equal(implCount, 105, `expected 105 implemented handlers, got ${implCount}`);

  const p = addPlayer(env, "u_schema", "SchemaTester");
  for (const id of SC_ROUNDTRIP_IDS) {
    const res = await call(env, p, id, {});
    assert.ok(res && typeof res === "object", `round-trip failed for ${id}`);
  }
  for (const id of CS_ONLY_IDS) {
    assert.equal(protocol.s1toc2.has(id), false);
    const out = await callRaw(env, p, id, {});
    assert.equal(out.length, 0, `cs-only ${id} must not emit S->C frame`);
  }
});

test("chat-ext private share, 11603/11607 cursors, report, cache, guild likes, 12044, guild & union aid persist", async (t) => {
  const dir = makeTempDir(t);
  let env = await openEnv(dir);
  const a = addPlayer(env, "u_a", "Alice");
  const b = addPlayer(env, "u_b", "Bob");

  // Add hero with link_id/link_weapon/extra_attr to verify upgraded 12044
  const liveA = env.store.getPlayer(a.id);
  const { core: coreA } = ensureCore(liveA, config);
  const hCfg = config.get("h4e5ro_cfg")["2"] || {};
  const heroBaseId = Number(Object.keys(hCfg)[0]);
  const hero = addHeroByBase(config, coreA, heroBaseId, 2);
  hero.l2i3nk_id = 55;
  hero.l2i3nk_weapon = 3;
  hero.e2x3tra_attr = [{ k: 1, v: 120 }];
  env.store.savePlayer(liveA);

  const showLineup = await call(env, liveA, 12044, {});
  assert.equal(showLineup.l2i3st.length, 1);
  const shownHero = showLineup.l2i3st[0].l2i3st.find((h) => h.i2d === hero.i2d);
  assert.ok(shownHero, "added hero should appear in 12044 lineup");
  assert.equal(shownHero.l2i3nk_id, 55);
  assert.equal(shownHero.l2i3nk_weapon, 3);
  assert.equal(shownHero.e2x3tra_attr[0].k, 1);
  assert.equal(shownHero.e2x3tra_attr[0].v, 120);

  // Join same guild via existing social system
  const gRes = await call(env, a, 15303, { n2a3me: "星辰公会", b2o3ard: "hello", t2y3pe: 0, l2e3v: 1, f2l3ag_id: 1 });
  assert.equal(gRes.r2e3s, 1);
  const gInfo = await call(env, a, 15300, {});
  const gid = toId(gInfo.g2u3ild_id);
  assert.ok(gid > 0);
  const joinRes = await call(env, b, 15304, { i2d: gid });
  assert.equal(joinRes.r2e3s, 2);

  // Private share 11615 -> 11608 read by Bob -> 11603 mark read -> 11607 delete -> 11608 empty -> new msg visible
  const sh = await call(env, a, 11615, { c2h3annel: 3, t2a3r_player_id: b.id, t2a3r_srv_id: 0, m2s3g: "share-link-1" });
  assert.equal(sh.c2o3de, 1);
  const histB = await call(env, b, 11608, { t2a3r_player_id: a.id });
  assert.equal(histB.r2e3s, 1);
  assert.ok(histB.t2a3lk_msg.some((m) => m.m2s3g === "share-link-1"));

  assert.equal((await callRaw(env, b, 11603, { r2i3d: 99, c2h3annel: 3 })).length, 0);
  assert.equal(env.store.getPlayer(b.id).state.socialExt.chat.readCursors["3"], 99);
  assert.equal((await callRaw(env, b, 11607, { p2l3ayer_id: a.id })).length, 0);
  const afterDel = await call(env, b, 11608, { t2a3r_player_id: a.id });
  assert.equal(afterDel.t2a3lk_msg.length, 0);
  await call(env, a, 11615, { c2h3annel: 3, t2a3r_player_id: b.id, t2a3r_srv_id: 0, m2s3g: "share-link-2" });
  const afterNew = await call(env, b, 11608, { t2a3r_player_id: a.id });
  assert.equal(afterNew.t2a3lk_msg.length, 1);
  assert.equal(afterNew.t2a3lk_msg[0].m2s3g, "share-link-2");

  // Report 11609
  const rep = await call(env, a, 11609, { i2d: b.id, t2y3pe: 1, c2o3ntent: "spam", e2v3idence: "msg1" });
  assert.equal(rep.r2e3s, 1);

  // Share cache 11618 -> 11619 valid & invalid
  const cMake = await call(env, a, 11618, { c2a3mp_type: 2, c2h3annel: 4 });
  assert.equal(cMake.r2e3s, 1);
  assert.ok(cMake.c2a3che_id > 0);
  const cGet = await call(env, b, 11619, { s2r3v_uid: cMake.s2r3v_uid, c2a3che_id: cMake.c2a3che_id });
  assert.equal(cGet.r2e3s, 1);
  const cMiss = await call(env, b, 11619, { s2r3v_uid: 1, c2a3che_id: 999999 });
  assert.equal(cMiss.r2e3s, 0);

  // Guild likes 11640 -> 11642 (also pushes 11641!) -> duplicate rejected
  const likes = await call(env, a, 11640, {});
  assert.ok(likes.all_list.length >= 1);
  assert.equal(likes.all_list[0].list[0].name, "Alice");
  const onlyId = likes.all_list[0].only_id;
  const goldBefore = getCurrency(ensureCore(env.store.getPlayer(a.id), config).core, "c2o3in");
  const lkMsgs = await callRaw(env, a, 11642, { only_id: onlyId, rank: 1 });
  assert.equal(lkMsgs.find((m) => m.id === 11642).data.c2o3de, 1);
  assert.ok(lkMsgs.some((m) => m.id === 11641), "11642 should push 11641");
  assert.ok(getCurrency(ensureCore(env.store.getPlayer(a.id), config).core, "c2o3in") > goldBefore);
  const lkDup = await call(env, a, 11642, { only_id: onlyId, rank: 1 });
  assert.equal(lkDup.c2o3de, 0);
  const oneLike = await call(env, b, 11641, {});
  assert.equal(oneLike.likes_list.length, 1);

  // Guild aid 15328 -> 15327 (uses real guild post!) -> 15331 -> 15332 -> 15333
  const st0 = await call(env, a, 15332, {});
  assert.ok(st0.a2i3d_award_info.length >= 1);
  const aidReq = await call(env, a, 15328, { a2w3ard_ids: [{ i2d: st0.a2i3d_award_info[0].a2w3ard_id }] });
  assert.equal(aidReq.r2e3s, 1);
  const aidListB = await call(env, b, 15327, {});
  assert.equal(aidListB.a2i3d_info.length, 1);
  assert.equal(aidListB.a2i3d_info[0].o2f3ficer, 100);
  const selfHelp = await call(env, a, 15331, { a2i3d_id: a.id });
  assert.equal(selfHelp.r2e3s, 0);
  const helpB = await call(env, b, 15331, { a2i3d_id: a.id });
  assert.equal(helpB.r2e3s, 1);
  const helpDup = await call(env, b, 15331, { a2i3d_id: a.id });
  assert.equal(helpDup.r2e3s, 0);
  const aidRank = await call(env, a, 15333, {});
  assert.equal(toId(aidRank.a2i3d_rank_list[0].p2l3ayer_id), b.id);
  assert.equal(aidRank.a2i3d_rank_list[0].w2e3ek_val, 1);

  // Union aid 22036 -> 22035 -> 22039 -> 22040 -> 22041
  const uReq = await call(env, a, 22036, { a2w3ard_ids: [{ i2d: 100 }] });
  assert.equal(uReq.r2e3s, 1);
  const uListB = await call(env, b, 22035, {});
  assert.equal(uListB.a2i3d_info.length, 1);
  const uHelp = await call(env, b, 22039, { a2i3d_id: a.id });
  assert.equal(uHelp.r2e3s, 1);

  // Reopen store and verify persistence
  env = await openEnv(dir);
  assert.equal(env.store.getPlayer(b.id).state.socialExt.chat.readCursors["3"], 99);
  const histAfter = await call(env, env.store.getPlayer(b.id), 11608, { t2a3r_player_id: a.id });
  assert.equal(histAfter.t2a3lk_msg.length, 1);
  assert.equal(histAfter.t2a3lk_msg[0].m2s3g, "share-link-2");
  const aidAfter = await call(env, env.store.getPlayer(a.id), 15332, {});
  assert.equal(aidAfter.c2u3r_times, 1);
  const uAfter = await call(env, env.store.getPlayer(a.id), 22040, {});
  assert.equal(uAfter.c2u3r_times, 1);
  const uRankAfter = await call(env, env.store.getPlayer(b.id), 22041, {});
  assert.equal(uRankAfter.a2i3d_rank_list[0].w2e3ek_val, 1);
  assert.equal((await call(env, env.store.getPlayer(b.id), 11619, { s2r3v_uid: cMake.s2r3v_uid, c2a3che_id: cMake.c2a3che_id })).r2e3s, 1);
  assert.equal((await call(env, env.store.getPlayer(a.id), 15330, {})).r2e3s, 1);
  assert.equal((await call(env, env.store.getPlayer(a.id), 15399, {})).c2o3de, 1);
  assert.equal((await call(env, env.store.getPlayer(a.id), 22038, {})).r2e3s, 1);
  assert.equal((await call(env, env.store.getPlayer(a.id), 22042, {})).c2o3de, 1);
});

test("friend-ext sworn team lifecycle, duplicate rename guard, 15001 vigor & blacklist persist", async (t) => {
  const dir = makeTempDir(t);
  let env = await openEnv(dir);
  const a = addPlayer(env, "s_a", "SwornA");
  const b = addPlayer(env, "s_b", "SwornB");
  const c = addPlayer(env, "s_c", "SwornC");
  const d = addPlayer(env, "s_d", "BlockedD");

  await call(env, b, 15000, {});
  await call(env, c, 15000, {});
  await call(env, d, 15000, {});

  // Set friend + gift sent + blocked on A and verify 15001 reflects real statuses
  const liveA = env.store.getPlayer(a.id);
  liveA.state.social = {
    friends: [b.id],
    blocked: [d.id],
    gifts: { day: new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10), sent: { [String(b.id)]: true }, received: {} },
  };
  env.store.savePlayer(liveA);
  const sync15001 = await call(env, liveA, 15001, {});
  const entryB = sync15001.l2i3st.find((x) => toId(x.p2l3ayer_id) === b.id);
  const entryD = sync15001.l2i3st.find((x) => toId(x.p2l3ayer_id) === d.id);
  assert.equal(entryB.t2y3pe, 0);
  assert.equal(entryB.v2i3gour_give_status, 1);
  assert.equal(entryD.t2y3pe, 1);

  // Create sworn teams A and D (to test duplicate rename guard)
  const d0 = getCurrency(ensureCore(env.store.getPlayer(a.id), config).core, "g2o3ld");
  assert.equal((await call(env, a, 13104, { n2a3me: "桃园三结义" })).c2o3de, 1);
  assert.equal((await call(env, d, 13104, { n2a3me: "已有小队" })).c2o3de, 1);
  assert.equal(getCurrency(ensureCore(env.store.getPlayer(a.id), config).core, "g2o3ld"), d0 - 100);
  assert.equal((await call(env, a, 13121, { n2a3me: "已有小队" })).c2o3de, 0);

  // Inviting nonexistent player is skipped cleanly
  const invGhost = await call(env, a, 13117, { player_ids: [{ p2l3ayer_id: 9999999 }] });
  assert.equal(invGhost.player_ids.length, 0);

  // B browses teams and applies
  const list = await call(env, b, 13107, {});
  const teamId = toId(list.teams.find((x) => x.n2a3me === "桃园三结义").i2d);
  assert.equal((await call(env, b, 13105, { team_id: teamId })).c2o3de, 1);
  assert.equal((await call(env, a, 13112, {})).applys.length, 1);
  assert.equal((await call(env, a, 13113, { player_ids: [{ p2l3ayer_id: b.id }], t2y3pe: 1 })).c2o3de, 1);

  // Claim daily login task 1 -> pushes 13122
  const claimMsgs = await callRaw(env, a, 13101, { t2a3sk_id: 1 });
  assert.equal(claimMsgs.find((m) => m.id === 13101).data.treasure_score, 5);
  assert.ok(claimMsgs.some((m) => m.id === 13122), "13101 should push 13122");
  assert.equal((await call(env, a, 13103, {})).c2o3de, 0);

  assert.equal((await call(env, a, 13121, { n2a3me: "星辰结义" })).c2o3de, 1);
  assert.equal((await call(env, a, 13117, { player_ids: [{ p2l3ayer_id: c.id }] })).c2o3de, 1);
  assert.equal((await call(env, c, 13118, {})).invites.length, 1);
  assert.equal((await call(env, c, 13119, { team_id: teamId })).c2o3de, 1);

  env = await openEnv(dir);
  const infoAfter = await call(env, env.store.getPlayer(b.id), 13100, {});
  assert.equal(infoAfter.n2a3me, "星辰结义");
  assert.equal(infoAfter.mems.length, 3);
  assert.equal(infoAfter.treasure_score, 5);

  assert.equal((await call(env, env.store.getPlayer(a.id), 13108, { l2e3ader_id: b.id })).c2o3de, 1);
  assert.equal((await call(env, env.store.getPlayer(b.id), 13109, { kick_id: a.id })).c2o3de, 1);
  const leaveMsgs = await callRaw(env, env.store.getPlayer(c.id), 13106, {});
  assert.equal(leaveMsgs.find((m) => m.id === 13106).data.c2o3de, 1);
  assert.ok(leaveMsgs.some((m) => m.id === 13110), "13106 should push 13110");
  assert.equal((await call(env, env.store.getPlayer(b.id), 13123, {})).c2o3de, 1);
  assert.equal(toId((await call(env, env.store.getPlayer(b.id), 13100, {})).i2d), 0);
});

test("union-ext authority from u4n5ion_cfg[3], zero-donate guard, 22016 season window, 22000 overview & persistence", async (t) => {
  const dir = makeTempDir(t);
  let env = await openEnv(dir);
  const a = addPlayer(env, "un_a", "Leader");
  const b = addPlayer(env, "un_b", "Member");

  await call(env, a, 15303, { n2a3me: "联盟公会", b2o3ard: "", t2y3pe: 0, l2e3v: 1, f2l3ag_id: 1 });
  const gInfo = await call(env, a, 15300, {});
  const gid = toId(gInfo.g2u3ild_id);
  assert.equal((await call(env, b, 15304, { i2d: gid })).r2e3s, 2);

  // Promote Bob to guild post 60 (执事): allowed mail (22008), denied flag/notice/rename
  const socialAcc = env.store.getAccount("__xk_social_system__");
  const memB = socialAcc.xkSocialDb.guilds[String(gid)].members.find((m) => Number(m.playerId) === b.id);
  memB.post = 60;
  env.store.saveAccount(socialAcc);

  assert.equal((await call(env, b, 22005, { u2n3ion_name: "越权改名" })).r2e3s, 0);
  assert.equal((await call(env, b, 22006, { u2n3ion_flag: 3 })).r2e3s, 0);
  assert.equal((await call(env, b, 22007, { u2n3ion_notice: "越权公告" })).r2e3s, 0);
  assert.equal((await call(env, b, 22008, { t2i3tle: "执事通知", c2o3ntent: "集合" })).r2e3s, 1);

  // Promote Bob to guild post 80 (副盟主): allowed flag & notice, denied rename
  memB.post = 80;
  env.store.saveAccount(socialAcc);
  assert.equal((await call(env, b, 22005, { u2n3ion_name: "副盟越权" })).r2e3s, 0);
  assert.equal((await call(env, b, 22006, { u2n3ion_flag: 3 })).r2e3s, 1);
  assert.equal((await call(env, b, 22007, { u2n3ion_notice: "齐心协力" })).r2e3s, 1);

  // Leader can rename, donate rejects 0
  assert.equal((await call(env, a, 22005, { u2n3ion_name: "黎明联盟" })).r2e3s, 1);
  assert.equal((await call(env, a, 22009, { t2i3mes: 0 })).r2e3s, 0);
  const dn = await call(env, a, 22009, { t2i3mes: 10 });
  assert.equal(dn.r2e3s, 1);
  assert.equal(dn.u2n3ion_donate, 100);
  assert.equal((await call(env, a, 22010, { n2u3m: 100 })).r2e3s, 1);
  assert.equal((await call(env, a, 22010, { n2u3m: 100 })).r2e3s, 0);
  assert.equal((await call(env, a, 22011, { u2n3ion_lev: 1 })).r2e3s, 1);

  // 22016 deterministic season end timestamp
  const s1 = await call(env, a, 22016, {});
  const s2 = await call(env, b, 22016, {});
  assert.equal(s1.e2n3d_sec, s2.e2n3d_sec);
  assert.ok(s1.e2n3d_sec > Math.floor(Date.now() / 1000));

  // Reopen store and verify 22000 & 22015
  env = await openEnv(dir);
  const ovA = await call(env, env.store.getPlayer(a.id), 22000, {});
  assert.equal(ovA.u2n3ion_name, "黎明联盟");
  assert.equal(ovA.u2n3ion_flag, 3);
  assert.equal(ovA.u2n3ion_post, 100);
  assert.equal(ovA.g2u3ild_list.length, 1);
  assert.equal(ovA.l2e3v_reward[0].l2e3v, 1);
  const ovB = await call(env, env.store.getPlayer(b.id), 22000, {});
  assert.equal(ovB.u2n3ion_post, 80);
  assert.equal((await call(env, env.store.getPlayer(a.id), 22016, {})).e2n3d_sec, s1.e2n3d_sec);
  assert.ok((await call(env, env.store.getPlayer(b.id), 22012, {})).l2i3st.length >= 1);
  assert.equal((await call(env, env.store.getPlayer(a.id), 22013, {})).u2n3ion_donate, 100);
});

test("fhall-ext overview, fast produce, collect all, auto-assign & remove heroes persist", async (t) => {
  const dir = makeTempDir(t);
  let env = await openEnv(dir);
  const p = addPlayer(env, "fh_a", "Builder");
  const live = env.store.getPlayer(p.id);
  const { core } = ensureCore(live, config);
  const arch2 = config.get("architecture_cfg")["2"] || {};
  const prodEntry = Object.entries(arch2).find(([, def]) => Number(def?.max_stationed || 0) > 0 && Number(def?.t2y3pe || 0) === 1);
  assert.ok(prodEntry);
  const prodBuildId = Number(prodEntry[0]);
  const pastSec = Math.floor(Date.now() / 1000) - 3600;
  const { city } = ensureCityState(live);
  city.buildings = [
    {
      uid: 1, id: prodBuildId, level: 1, state: 8, pos_x: 10, pos_y: 10, dir: 0,
      output_tick: pastSec, prosperity: 100, heroes: [],
    },
  ];
  city.packed = [];
  city.nextUid = 10;
  const hCfg = config.get("h4e5ro_cfg")["2"] || {};
  addHeroByBase(config, core, Number(Object.keys(hCfg)[0]), 1);
  env.store.savePlayer(live);

  const ov = await call(env, live, 13419, {});
  assert.equal(ov.free_count, 2);
  const producedItemId = ov.data[0].output[0].item_id;
  // 给 1001 级建筑并塞入临界经验，验证 13420 快速生产真正结算 player.level 而非只让前端动画误报
  live.level = 1;
  core.currency.e2x3p = 1490;
  city.buildings.push({
    uid: 2, id: 1001, level: 1, state: 8, pos_x: 12, pos_y: 12, dir: 0,
    output_tick: pastSec, prosperity: 80, heroes: [],
  });
  env.store.savePlayer(live);
  const fastReply = await call(env, live, 13420, {});
  assert.equal(fastReply.c2o3de, 1);
  assert.equal(fastReply.level, 1, "13420 回包 level 应为加经验前等级，供前端与 goods 叠加动画");
  assert.equal(fastReply.exp, 1490, "13420 回包 exp 应取真实 core.currency.e2x3p");
  assert.ok(fastReply.goods.some((g) => g.item_id === 4 && g.num > 0), "13420 应产出主角经验");
  assert.ok(env.store.getPlayer(p.id).level > 1, "13420 必须真正提升玩家等级");
  assert.equal((await call(env, live, 13421, {})).c2o3de, 1);
  assert.ok((await call(env, live, 13422, { item_id: producedItemId })).data.length >= 1);
  assert.ok(Array.isArray((await call(env, live, 13423, {})).data));
  assert.equal((await call(env, live, 13425, { uid: 1 })).c2o3de, 1);
  assert.equal((await call(env, live, 13430, { list: [{ arch_uid: 1 }] })).code, 1);

  env = await openEnv(dir);
  const reopened = env.store.getPlayer(p.id);
  assert.equal((await call(env, reopened, 13419, {})).free_count, 1);
  assert.ok((await call(env, reopened, 13429, {})).list[0].hero_ids.length >= 1);
  assert.equal((await call(env, reopened, 13431, {})).code, 1);
  assert.equal((await call(env, env.store.getPlayer(p.id), 13429, {})).list[0].hero_ids.length, 0);
});

test("missing handlers: chat shares, friend gifts, arena ext, kfdan buy, union dungeon & persistence", async (t) => {
  const dir = makeTempDir(t);
  let env = await openEnv(dir);
  const a = addPlayer(env, "m_a", "HeroA", { diamonds: 10000 });
  const b = addPlayer(env, "m_b", "HeroB", { diamonds: 10000 });

  // Setup hero & bag item for A
  const liveA = env.store.getPlayer(a.id);
  const { core: coreA } = ensureCore(liveA, config);
  const hCfg = config.get("h4e5ro_cfg")["2"] || {};
  const heroBaseId = Number(Object.keys(hCfg)[0]);
  const hero = addHeroByBase(config, coreA, heroBaseId, 2);
  addBagItem(coreA, 20110101, 10, config);
  liveA.state.socialExt = liveA.state.socialExt || {};
  liveA.state.socialExt.friendGift = {
    level: 2,
    exp: 20,
    claimedLevels: [],
    boxId: 1,
    spot: 6,
    gifts: [
      { id: 101, giftId: 1, playerId: b.id, name: "HeroB", times: 1, status: 0, expireSec: Math.floor(Date.now() / 1000) + 3600 },
      { id: 102, giftId: 1, playerId: b.id, name: "HeroB", times: 1, status: 0, expireSec: Math.floor(Date.now() / 1000) + 3600 },
    ],
  };
  env.store.savePlayer(liveA);

  // Chat share pairs
  const g11604 = await call(env, liveA, 11604, { h2e3ro_id: hero.i2d, g2r3oup: 2, i2d: 77 });
  assert.equal(g11604.r2e3s, 1);
  const g11605 = await call(env, b, 11605, { z2o3ne_id: g11604.s2r3v_id, c2a3che_id: g11604.c2a3che_id });
  assert.equal(g11605.r2e3s, 1);
  assert.equal(g11605.b2a3se_id, heroBaseId);

  const h11610 = await call(env, liveA, 11610, { h2e3ro_id: hero.i2d, c2h3annel: 1 });
  assert.equal(h11610.r2e3s, 1);
  const h11611 = await call(env, b, 11611, { s2r3v_uid: h11610.s2r3v_uid, c2a3che_id: h11610.c2a3che_id });
  assert.equal(h11611.r2e3s, 1);
  assert.equal(h11611.h2e3ro_list[0].b2a3se_id, heroBaseId);

  const r11612 = await call(env, liveA, 11612, { i2t3em_id: 20110101, c2h3annel: 1 });
  assert.equal(r11612.r2e3s, 1);
  const r11613 = await call(env, b, 11613, { s2r3v_uid: r11612.s2r3v_uid, c2a3che_id: r11612.c2a3che_id });
  assert.equal(r11613.r2e3s, 1);
  assert.equal(r11613.r2u3ne_base_id, 20110101);

  const s11616 = await call(env, liveA, 11616, { c2h3annel: 1, w2i3n_count: 5 });
  assert.equal(s11616.r2e3s, 1);
  const s11617 = await call(env, b, 11617, { s2r3v_uid: s11616.s2r3v_uid, c2a3che_id: s11616.c2a3che_id });
  assert.equal(s11617.r2e3s, 1);
  assert.ok(s11617.h2e3ro_list.length >= 1);
  assert.ok(s11617.h2e3ro_list.some((h) => h.b2a3se_id === heroBaseId));

  const s11632 = await call(env, liveA, 11632, { c2h3annel: 1, w2i3n_count: 7 });
  assert.equal(s11632.r2e3s, 1);
  const s11633 = await call(env, b, 11633, { s2r3v_uid: s11632.s2r3v_uid, c2a3che_id: s11632.c2a3che_id });
  assert.equal(s11633.r2e3s, 1);
  assert.ok(s11633.h2e3ro_list.length >= 1);
  assert.ok(s11633.h2e3ro_list.some((h) => h.i2d === hero.i2d));

  // Friend gifts: 15020 -> 15022 -> 15025 -> 15023 -> 15024
  assert.equal((await call(env, liveA, 15020, {})).g2i3ft_list.length, 2);
  assert.equal((await call(env, liveA, 15022, { l2i3st: [{ i2d: 101 }] })).c2o3de, 1);
  assert.equal((await call(env, liveA, 15022, { l2i3st: [{ i2d: 101 }] })).c2o3de, 0);
  assert.equal((await call(env, liveA, 15025, {})).c2o3de, 1); // claims 102, spot becomes 16 >= 10
  assert.equal((await call(env, liveA, 15023, { f2r3iend_lev: 2 })).c2o3de, 1);
  assert.equal((await call(env, liveA, 15023, { f2r3iend_lev: 2 })).c2o3de, 0);
  const box = await call(env, liveA, 15024, {});
  assert.equal(box.c2o3de, 1);
  assert.equal(box.n2e3xt_box_id, 2);

  // Arena ext (21611, 21605, 21615, 21608, 21612, 21613) + KFDan (21714)
  const buyA = await call(env, liveA, 21611, { t2i3mes: 2 });
  assert.equal(buyA.c2o3de, 1);
  assert.equal(buyA.b2u3y_times, 2);
  const liveA2 = env.store.getPlayer(a.id);
  liveA2.state.battle.arena.totalTimes = 15;
  liveA2.state.battle.arena.point = 1200;
  liveA2.state.battle.arena.history.push({ rec: 1 });
  env.store.savePlayer(liveA2);
  assert.equal((await call(env, liveA2, 21605, { i2d: 301 })).c2o3de, 1);
  assert.equal((await call(env, liveA2, 21605, { i2d: 301 })).c2o3de, 0);
  assert.equal((await call(env, liveA2, 21615, { i2d: 2 })).c2o3de, 1);
  assert.equal((await call(env, liveA2, 21615, { i2d: 2 })).c2o3de, 0);
  assert.equal((await call(env, liveA2, 21608, {})).f2l3ag, 1);
  assert.equal((await call(env, liveA2, 21612, {})).p2o3int, 1200);
  assert.ok((await call(env, liveA2, 21613, {})).p2o3s >= 1);
  assert.equal((await call(env, liveA2, 21714, { t2i3mes: 2 })).c2o3de, 1);

  // Union dungeon (22021 -> 22022 -> 22024 -> 22022 kill -> 22025 -> 22026 -> 22027)
  ensureCore(liveA2, config).core.f2c = 20000;
  env.store.savePlayer(liveA2);
  await call(env, liveA2, 15303, { n2a3me: "副本公会", b2o3ard: "", t2y3pe: 0, l2e3v: 1, f2l3ag_id: 1 });
  const dun0 = await call(env, liveA2, 22021, {});
  assert.equal(dun0.c2u3r_id, 1);
  assert.equal(dun0.t2i3mes, 2);
  assert.equal((await call(env, liveA2, 22022, { i2d: 1 })).c2o3de, 1);
  assert.equal((await call(env, liveA2, 22024, {})).c2o3de, 1);
  assert.equal((await call(env, liveA2, 22022, { i2d: 1 })).c2o3de, 1);
  assert.equal((await call(env, liveA2, 22022, { i2d: 1 })).c2o3de, 1); // 3 hits * 20000 kills 50000 HP stage 1
  assert.equal((await call(env, liveA2, 22025, { i2d: 1 })).c2o3de, 1);
  assert.equal((await call(env, liveA2, 22025, { i2d: 1 })).c2o3de, 0);
  assert.equal((await call(env, liveA2, 22026, {})).p2a3ss_log.length, 1);
  assert.equal((await call(env, liveA2, 22027, { i2d: 1 })).r2a3nk_list.length, 1);

  // Reopen store and verify all persisted
  env = await openEnv(dir);
  const reA = env.store.getPlayer(a.id);
  assert.equal((await call(env, env.store.getPlayer(b.id), 11611, { s2r3v_uid: h11610.s2r3v_uid, c2a3che_id: h11610.c2a3che_id })).r2e3s, 1);
  assert.equal((await call(env, reA, 15020, {})).b2o3x_id, 2);
  assert.equal((await call(env, reA, 22021, {})).c2u3r_id, 2);
  assert.equal((await call(env, reA, 21611, { t2i3mes: 0 })).b2u3y_times, 2);
  assert.equal((await call(env, reA, 23813, { openid: "test" })).code, 1);
  assert.equal((await call(env, reA, 22100, {})).g2i3ft_list.length, 0);
  assert.equal((await call(env, reA, 22102, {})).s2i3gn, 0);
});

test("deleted player references never crash across chat, friend, union, aid, likes & dungeon", async (t) => {
  const dir = makeTempDir(t);
  let env = await openEnv(dir);
  const a = addPlayer(env, "dp_a", "Survivor");
  const b = addPlayer(env, "dp_b", "Ghost");

  // Populate cross-player refs involving Bob
  await call(env, a, 15303, { n2a3me: "容错公会", b2o3ard: "", t2y3pe: 0, l2e3v: 1, f2l3ag_id: 1 });
  const gid = toId((await call(env, a, 15300, {})).g2u3ild_id);
  await call(env, b, 15304, { i2d: gid });
  await call(env, b, 11615, { c2h3annel: 3, t2a3r_player_id: a.id, t2a3r_srv_id: 0, m2s3g: "bye" });
  await call(env, a, 11640, {});
  await call(env, a, 15328, { a2w3ard_ids: [{ i2d: 100 }] });
  await call(env, b, 15331, { a2i3d_id: a.id });
  await call(env, b, 22009, { t2i3mes: 1 });
  await call(env, b, 22022, { i2d: 1 });
  await call(env, a, 13104, { n2a3me: "容错结义" });
  const tid = toId((await call(env, a, 13100, {})).i2d);
  await call(env, b, 13105, { team_id: tid });
  await call(env, a, 13113, { player_ids: [{ p2l3ayer_id: b.id }], t2y3pe: 1 });
  const liveA = env.store.getPlayer(a.id);
  liveA.state.social.friends = [b.id];
  env.store.savePlayer(liveA);

  // Physically delete Bob from persisted store (and social player index)
  const bId = b.id;
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    if (fs.statSync(p).isFile() && name.includes("json")) {
      const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
      if (parsed?.players && parsed.players[String(bId)]) {
        delete parsed.players[String(bId)];
        fs.writeFileSync(p, JSON.stringify(parsed));
      }
      if (parsed?.accounts?.__xk_social_system__?.xkSocialDb?.players?.[String(bId)]) {
        delete parsed.accounts.__xk_social_system__.xkSocialDb.players[String(bId)];
        fs.writeFileSync(p, JSON.stringify(parsed));
      }
    }
  }

  // Reopen and query every cross-player endpoint as Survivor
  env = await openEnv(dir);
  const surv = env.store.getPlayer(a.id);
  assert.equal(env.store.getPlayer(bId), null, "Bob should be deleted");
  for (const [id, req] of [
    [11608, { t2a3r_player_id: bId }],
    [11640, {}],
    [13100, {}],
    [13107, {}],
    [13112, {}],
    [15001, {}],
    [15327, {}],
    [15332, {}],
    [15333, {}],
    [15445, {}],
    [22000, {}],
    [22001, {}],
    [22013, {}],
    [22021, {}],
    [22026, {}],
    [22027, { i2d: 1 }],
  ]) {
    const res = await call(env, surv, id, req);
    assert.ok(res && typeof res === "object", `handler ${id} crashed on deleted player`);
  }
});

test("multi-client hub pushes for guild likes, sworn team, and real online status", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir, { withHub: true });
  const a = addPlayer(env, "mh_a", "SwornLeader");
  const b = addPlayer(env, "mh_b", "SwornMate");
  const sA = makeSession(env.store, a);
  const sB = makeSession(env.store, b);
  env.hub.attach(sA);
  env.hub.attach(sB);

  const sendAs = async (session, id, reqData = {}) => {
    const cFields = protocol.c1tos2.get(id);
    const cPayload = { ...defaultForFields(cFields, 0), ...reqData };
    session.sent.length = 0;
    await env.dispatch.invoke(session, id, decodeFields(cFields, encodeFields(cFields, cPayload)));
    return session.sent.map((m) => ({
      id: m.id,
      data: decodeFields(protocol.s1toc2.get(m.id), encodeFields(protocol.s1toc2.get(m.id), m.data)),
    }));
  };

  // Guild likes 11642 pushes 11641 live to guildmate Bob
  await sendAs(sA, 15303, { n2a3me: "点赞公会", b2o3ard: "", t2y3pe: 0, l2e3v: 1, f2l3ag_id: 1 });
  const gid = toId((await sendAs(sA, 15300)).find((m) => m.id === 15300).data.g2u3ild_id);
  await sendAs(sB, 15304, { i2d: gid });
  const likesA = (await sendAs(sA, 11640)).find((m) => m.id === 11640).data;
  const onlyId = likesA.all_list[0].only_id;
  sB.sent.length = 0;
  await sendAs(sA, 11642, { only_id: onlyId, rank: 1 });
  assert.ok(sB.sent.some((m) => m.id === 11641), "guildmate should receive live 11641 push");

  // Union 22001 reflects real hub online status
  const uOn = (await sendAs(sA, 22001)).find((m) => m.id === 22001).data;
  assert.equal(uOn.l2i3st.find((m) => toId(m.p2l3ayer_id) === b.id).s2t3atus, 1);
  env.hub.detach(sB);
  const uOff = (await sendAs(sA, 22001)).find((m) => m.id === 22001).data;
  assert.equal(uOff.l2i3st.find((m) => toId(m.p2l3ayer_id) === b.id).s2t3atus, 0);
  env.hub.attach(sB);

  // Sworn team: apply -> 13124 to leader; approve -> 13111 to both; task claim -> 13122 to both; leave -> 13110/13111 to leader
  await sendAs(sA, 13104, { n2a3me: "实时结义" });
  const teamId = toId((await sendAs(sA, 13100)).find((m) => m.id === 13100).data.i2d);
  sA.sent.length = 0;
  await sendAs(sB, 13105, { team_id: teamId });
  assert.ok(sA.sent.some((m) => m.id === 13124), "leader should receive 13124 apply push");

  sB.sent.length = 0;
  await sendAs(sA, 13113, { player_ids: [{ p2l3ayer_id: b.id }], t2y3pe: 1 });
  assert.ok(sB.sent.some((m) => m.id === 13111), "new sworn mate should receive 13111 member sync");

  sB.sent.length = 0;
  await sendAs(sA, 13101, { t2a3sk_id: 1 });
  assert.ok(sB.sent.some((m) => m.id === 13122), "sworn mate should receive 13122 score sync");

  sA.sent.length = 0;
  await sendAs(sB, 13106, {});
  assert.ok(sA.sent.some((m) => m.id === 13110), "leader should receive 13110 member-left push");
  assert.ok(sA.sent.some((m) => m.id === 13111), "leader should receive 13111 updated mems push");

  // Invite -> 13125 to invitee
  sB.sent.length = 0;
  await sendAs(sA, 13117, { player_ids: [{ p2l3ayer_id: b.id }] });
  assert.ok(sB.sent.some((m) => m.id === 13125), "invitee should receive 13125 invite push");

  // Disband -> 13110/13111 to leader and 13125 cleared for invitee
  sB.sent.length = 0;
  await sendAs(sA, 13123, {});
  assert.ok(sB.sent.some((m) => m.id === 13125), "invitee should receive 13125 clear push on disband");
});
