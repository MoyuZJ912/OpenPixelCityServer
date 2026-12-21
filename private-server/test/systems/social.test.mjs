// systems-social 测试：真实 codec + 临时 store + 真实 dispatcher + social.register。
// 写→读一致、跨角色（公会/好友/聊天/排行）、重启持久化、回包 schema 可编解码。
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
import { createSessionHub } from "../../src/ws/hub.js";
import { createScheduler } from "../../src/systems/scheduler.js";
import social, { cleanupDeletedPlayers, runGuildWeeklyReset } from "../../src/systems/social/index.js";
import { GM_BOT_ID, GM_BOT_NAME } from "../../src/systems/gm/index.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROTO_PATH = path.resolve(process.env.XK_ROOT || path.resolve(HERE, "../../../.."), "_meta/xkpro.decoded.json");
const GROUP_PATH = path.resolve(
  HERE,
  "../../../integration/protocol-usage/group-assignment.json",
);
const protocol = loadProtocol(PROTO_PATH);
const groups = JSON.parse(fs.readFileSync(GROUP_PATH, "utf8")).groups;

const WS_AUTH_IDS = [10000, 10001, 10002, 10003, 10004, 10005, 10006, 11716];

function idOf(value) {
  if (typeof value === "string" && value.includes("~")) {
    const [hi, lo] = value.split("~").map(Number);
    return hi * 4294967296 + lo;
  }
  return Number(value);
}

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-social-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(HERE, "../../../.."));
const realConfig = await loadConfigs(PROJECT_ROOT);

function openEnv(dataDir, { withHub = false, withScheduler = false, useRealConfig = false } = {}) {
  const config = useRealConfig ? realConfig : { get: () => null };
  const store = createStore({ dataDir, log: () => {} });
  const hub = withHub ? createSessionHub({ protocol, store, log: () => {} }) : undefined;
  const scheduler = withScheduler ? createScheduler({ log: () => {}, ctx: { hub, store, config } }) : undefined;
  const dispatch = createDispatcher({ protocol, store, config, hub, scheduler, log: () => {} });
  social.register(dispatch, { protocol, store, config, hub, scheduler, log: () => {} });
  return { store, dispatch, hub, scheduler, config };
}

function addPlayer(env, uid, name, sex = 1) {
  env.store.getOrCreateAccount(uid, { channel: "local" });
  return env.store.createPlayer(uid, { name, sex });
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
    assert.ok(fields, `register handler ${msg.id} has S→C schema`);
    let bytes;
    assert.doesNotThrow(() => {
      bytes = encodeFields(fields, msg.data);
    }, `reply ${msg.id} payload must encode with protocol schema`);
    const scFrame = buildSCFrame(msg.id, bytes, 22);
    const parsed = parseSCFrame(scFrame, 22);
    assert.ok(parsed && parsed.id === msg.id);
    const decoded = decodeFields(fields, parsed.codec);
    out.push({ id: msg.id, data: msg.data, decoded });
  }
  return out;
}

async function call(env, client, id, input) {
  const cFields = protocol.c1tos2.get(id);
  assert.ok(cFields, `protocol ${id} has C→S schema`);
  const full = { ...defaultForFields(cFields, 0), ...(input || {}) };
  const cBytes = encodeFields(cFields, full);
  const csFrame = buildCSFrame(id, cBytes, 22, 39);
  const parsed = parseCSFrame(csFrame, 22);
  assert.ok(parsed && parsed.id === id);
  assert.equal(parsed.seq, 39);
  const decoded = decodeFields(cFields, parsed.payload);
  client.sent.length = 0;
  await env.dispatch.handle(client, id, decoded);
  const raw = client.sent.splice(0);
  const validated = validateSent(raw);
  const reply = validated.find((m) => m.id === id);
  assert.ok(reply, `protocol ${id} must produce a reply`);
  return {
    reply: reply.decoded,
    data: reply.data,
    pushes: validated.filter((m) => m.id !== id),
  };
}

test("公会：15303 创建 → 15300/15301 读一致；重启后仍在", async (t) => {
  const dir = makeTempDir(t);
  let env = openEnv(dir);
  const alice = addPlayer(env, "alice", "Alice", 1);
  let aliceClient = makeClient(env.store, alice);

  const created = await call(env, aliceClient, 15303, {
    n2a3me: "龙之谷",
    b2o3ard: "欢迎加入",
    f2l3ag_id: 7,
    l2e3v: 1,
    t2y3pe: 1,
  });
  assert.equal(created.reply.r2e3s, 1);

  const info = await call(env, aliceClient, 15300, {});
  const guildId = idOf(info.reply.g2u3ild_id);
  assert.ok(guildId > 0, "created guild has an id");
  assert.equal(info.reply.n2a3me, "龙之谷");
  assert.equal(info.reply.p2o3st, 100);

  const members = await call(env, aliceClient, 15301, { g2u3ild_id: "0~0" });
  assert.equal(members.reply.m2e3mbers.length, 1);
  assert.equal(idOf(members.reply.m2e3mbers[0].p2l3ayer_id), alice.id);
  assert.equal(members.reply.m2e3mbers[0].n2a3me, "Alice");

  assert.equal(env.store.getPlayer(alice.id).state.social.guildId, guildId, "player.state 持久化公会 id");

  // 重启：新 store/dispatcher 读同一 dataDir
  env = openEnv(dir);
  const aliceReloaded = env.store.getPlayer(alice.id);
  aliceClient = makeClient(env.store, aliceReloaded);
  const info2 = await call(env, aliceClient, 15300, {});
  assert.equal(idOf(info2.reply.g2u3ild_id), guildId);
  assert.equal(info2.reply.n2a3me, "龙之谷");
  const members2 = await call(env, aliceClient, 15301, { g2u3ild_id: "0~0" });
  assert.equal(members2.reply.m2e3mbers.length, 1);
});

test("公会：15304 申请 / 15313 同意 / 15325 捐献 / 改名 / 退出（重启保留）", async (t) => {
  const dir = makeTempDir(t);
  let env = openEnv(dir);
  const alice = addPlayer(env, "alice", "Alice", 1);
  const bob = addPlayer(env, "bob", "Bob", 2);
  let aliceClient = makeClient(env.store, alice);
  let bobClient = makeClient(env.store, bob);

  const create = await call(env, aliceClient, 15303, {
    n2a3me: "星辰",
    b2o3ard: "招人",
    f2l3ag_id: 3,
    l2e3v: 1,
    t2y3pe: 1, // 需要审批
  });
  assert.equal(create.reply.r2e3s, 1);
  const gid = env.store.getPlayer(alice.id).state.social.guildId;
  assert.ok(gid > 0);

  // Bob 申请加入（写）
  const applied = await call(env, bobClient, 15304, { i2d: gid });
  assert.equal(applied.reply.r2e3s, 1);
  assert.equal(idOf(applied.reply.i2d), gid);

  // Alice 读申请列表
  const applies = await call(env, aliceClient, 15312, {});
  assert.equal(applies.reply.l2i3st.length, 1);
  assert.equal(idOf(applies.reply.l2i3st[0].p2l3ayer_id), bob.id);

  // 同意（写）
  const accepted = await call(env, aliceClient, 15313, {
    p2l3ayer_id: bob.id,
    t2y3pe: 1,
  });
  assert.equal(accepted.reply.r2e3s, 1);

  // Bob 读公会信息；Alice 读成员列表
  const bobInfo = await call(env, bobClient, 15300, {});
  assert.equal(idOf(bobInfo.reply.g2u3ild_id), gid);
  assert.equal(bobInfo.reply.n2a3me, "星辰");
  assert.equal(bobInfo.reply.p2o3st, 10);
  const members = await call(env, aliceClient, 15301, { g2u3ild_id: "0~0" });
  assert.equal(members.reply.m2e3mbers.length, 2);
  assert.deepEqual(
    members.reply.m2e3mbers.map((m) => idOf(m.p2l3ayer_id)).sort((a, b) => a - b),
    [alice.id, bob.id].sort((a, b) => a - b),
  );

  // 捐献（写）→ 15324 读
  const donated = await call(env, bobClient, 15325, { c2o3unt: 3 });
  assert.equal(donated.reply.r2e3s, 1);
  assert.equal(donated.reply.c2o3unt, 3);
  const sacrifice = await call(env, aliceClient, 15324, {});
  assert.equal(sacrifice.reply.s2a3crifice_num, 3);
  assert.ok(sacrifice.reply.l2o3g.length >= 1);
  assert.equal(
    sacrifice.reply.l2o3g.some((x) => idOf(x.p2l3ayer_id) === bob.id),
    true,
  );

  // 改名/公告
  const renamed = await call(env, aliceClient, 15317, { n2a3me: "星辰2" });
  assert.equal(renamed.reply.r2e3s, 1);
  assert.equal(renamed.reply.n2a3me, "星辰2");
  const board = await call(env, aliceClient, 15310, { c2o3ntent: "新公告板" });
  assert.equal(board.reply.r2e3s, 1);
  assert.equal(board.reply.c2o3ntent, "新公告板");
  const notice = await call(env, aliceClient, 15318, { n2o3tice: "本周活跃" });
  assert.equal(notice.reply.r2e3s, 1);
  assert.equal(notice.reply.n2o3tice, "本周活跃");

  // 重启后成员/捐献/名称保留
  env = openEnv(dir);
  aliceClient = makeClient(env.store, env.store.getPlayer(alice.id));
  bobClient = makeClient(env.store, env.store.getPlayer(bob.id));
  const bobInfo2 = await call(env, bobClient, 15300, {});
  assert.equal(idOf(bobInfo2.reply.g2u3ild_id), gid);
  assert.equal(bobInfo2.reply.n2a3me, "星辰2");
  const sacrifice2 = await call(env, aliceClient, 15324, {});
  assert.equal(sacrifice2.reply.s2a3crifice_num, 3);
  const members2 = await call(env, aliceClient, 15301, { g2u3ild_id: "0~0" });
  assert.equal(members2.reply.m2e3mbers.length, 2);

  // Bob 退出（写）；Alice 成员列表变 1
  const left = await call(env, bobClient, 15305, {});
  assert.equal(left.reply.r2e3s, 1);
  assert.equal(env.store.getPlayer(bob.id).state.social.guildId, 0);
  const bobInfo3 = await call(env, bobClient, 15300, {});
  assert.equal(idOf(bobInfo3.reply.g2u3ild_id), 0);
  assert.equal(bobInfo3.reply.n2a3me, "");
  const members3 = await call(env, aliceClient, 15301, { g2u3ild_id: "0~0" });
  assert.equal(members3.reply.m2e3mbers.length, 1);
});

test("好友：15002 申请 → 15005 列表 → 15006 同意 → 15000 双向列表/15011 搜索/15013 赠送 → 15014 领取 → 15009 删除，重启保留", async (t) => {
  const dir = makeTempDir(t);
  let env = openEnv(dir);
  const alice = addPlayer(env, "alice", "Alice", 1);
  const bob = addPlayer(env, "bob", "Bob", 2);
  let aliceClient = makeClient(env.store, alice);
  let bobClient = makeClient(env.store, bob);

  let list = await call(env, aliceClient, 15000, {});
  assert.equal(list.reply.l2i3st.length, 1);
  const initBot = list.reply.l2i3st.find((x) => idOf(x.p2l3ayer_id) === GM_BOT_ID);
  assert.ok(initBot, "permanent GM bot friend must be present");
  assert.equal(initBot.n2a3me, GM_BOT_NAME);
  assert.equal(initBot.i2s3_online, 1);
  assert.ok(initBot.o2f3ficer >= 1);

  const request = await call(env, aliceClient, 15002, { p2l3ayer_id: bob.id });
  assert.equal(request.reply.c2o3de, 1);
  assert.equal(idOf(request.reply.p2l3ayer_id), bob.id);

  const bobRequests = await call(env, bobClient, 15005, {});
  assert.equal(bobRequests.reply.l2i3st.length, 1);
  assert.equal(idOf(bobRequests.reply.l2i3st[0].p2l3ayer_id), alice.id);
  assert.equal(bobRequests.reply.l2i3st[0].n2a3me, "Alice");

  const accept = await call(env, bobClient, 15006, { p2l3ayer_id: alice.id, t2y3pe: 1 });
  assert.equal(accept.reply.c2o3de, 1);

  list = await call(env, aliceClient, 15000, {});
  assert.equal(list.reply.l2i3st.length, 2);
  const bobEntry = list.reply.l2i3st.find((x) => idOf(x.p2l3ayer_id) === bob.id);
  assert.ok(bobEntry);
  assert.equal(bobEntry.n2a3me, "Bob");
  assert.ok(list.reply.l2i3st.some((x) => idOf(x.p2l3ayer_id) === GM_BOT_ID));
  assert.equal(env.store.getPlayer(alice.id).state.social.friends.includes(bob.id), true);

  const bobList = await call(env, bobClient, 15000, {});
  assert.equal(bobList.reply.l2i3st.length, 2);
  assert.ok(bobList.reply.l2i3st.some((x) => idOf(x.p2l3ayer_id) === alice.id));
  assert.ok(bobList.reply.l2i3st.some((x) => idOf(x.p2l3ayer_id) === GM_BOT_ID));

  const search = await call(env, aliceClient, 15011, { n2a3me: "Bob" });
  assert.equal(search.reply.c2o3de, 1);
  assert.equal(idOf(search.reply.p2l3ayer_id), bob.id);
  assert.equal(search.reply.n2a3me, "Bob");

  const give = await call(env, aliceClient, 15013, {
    l2i3st: [{ p2l3ayer_id: bob.id }],
    k2f3_list: [],
  });
  assert.equal(give.reply.c2o3de, 1);
  assert.equal(give.reply.s2u3cc_list.length, 1);
  assert.equal(idOf(give.reply.s2u3cc_list[0].p2l3ayer_id), bob.id);

  const claim = await call(env, bobClient, 15014, {
    l2i3st: [{ p2l3ayer_id: alice.id }],
    k2f3_list: [],
  });
  assert.equal(claim.reply.c2o3de, 1);
  assert.equal(claim.reply.s2u3cc_list.length, 1);
  assert.equal(idOf(claim.reply.s2u3cc_list[0].p2l3ayer_id), alice.id);
  const bobList2 = await call(env, bobClient, 15000, {});
  assert.equal(bobList2.reply.l2i3st.find((x) => idOf(x.p2l3ayer_id) === alice.id).v2i3gour_gain_status, 1);

  // 重启后好友/领取状态保留
  env = openEnv(dir);
  aliceClient = makeClient(env.store, env.store.getPlayer(alice.id));
  bobClient = makeClient(env.store, env.store.getPlayer(bob.id));
  const listAfterRestart = await call(env, aliceClient, 15000, {});
  assert.equal(listAfterRestart.reply.l2i3st.length, 2);
  assert.ok(listAfterRestart.reply.l2i3st.some((x) => idOf(x.p2l3ayer_id) === bob.id));
  assert.ok(listAfterRestart.reply.l2i3st.some((x) => idOf(x.p2l3ayer_id) === GM_BOT_ID));
  const bobAfterRestart = await call(env, bobClient, 15000, {});
  assert.equal(bobAfterRestart.reply.l2i3st.length, 2);

  // 删除好友（写）→ 双方列表仅剩 OpenPixelCityServer
  const del = await call(env, bobClient, 15009, {
    l2i3st: [{ p2l3ayer_id: alice.id }],
    k2f3_list: [],
  });
  assert.equal(del.reply.c2o3de, 1);
  const aliceAfterDelete = await call(env, aliceClient, 15000, {});
  assert.equal(aliceAfterDelete.reply.l2i3st.length, 1);
  assert.equal(idOf(aliceAfterDelete.reply.l2i3st[0].p2l3ayer_id), GM_BOT_ID);
  const bobAfterDelete = await call(env, bobClient, 15000, {});
  assert.equal(bobAfterDelete.reply.l2i3st.length, 1);
  assert.equal(idOf(bobAfterDelete.reply.l2i3st[0].p2l3ayer_id), GM_BOT_ID);
});

test("聊天：11601 发送（含 11606 回推）→ 11602 历史；重启保留；私聊只对相关角色可见", async (t) => {
  const dir = makeTempDir(t);
  let env = openEnv(dir);
  const alice = addPlayer(env, "alice", "Alice", 1);
  const bob = addPlayer(env, "bob", "Bob", 2);
  let aliceClient = makeClient(env.store, alice);
  let bobClient = makeClient(env.store, bob);

  const sent = await call(env, aliceClient, 11601, {
    c2h3annel: 1,
    t2a3r_player_id: "0~0",
    t2a3r_srv_id: 0,
    m2s3g: "世界频道你好",
  });
  assert.equal(sent.reply.c2o3de, 1);
  const push = sent.pushes.find((p) => p.id === 11606);
  assert.ok(push, "发送后回推 11606");
  assert.equal(push.decoded.m2s3g, "世界频道你好");
  assert.equal(idOf(push.decoded.p2l3ayer_id), alice.id);
  const onlyMsgId = push.decoded.only_msg_id;

  const history = await call(env, aliceClient, 11602, {});
  assert.equal(history.reply.m2s3g_list.length, 1);
  assert.equal(history.reply.m2s3g_list[0].m2s3g, "世界频道你好");
  assert.equal(history.reply.m2s3g_list[0].c2h3annel, 1);
  assert.equal(idOf(history.reply.m2s3g_list[0].p2l3ayer_id), alice.id);

  // 另一个角色也能看到世界频道
  const bobHistory = await call(env, bobClient, 11602, {});
  assert.equal(bobHistory.reply.m2s3g_list.length, 1);

  // 点赞（11650 写）→ 11602 读到 likes
  const liked = await call(env, aliceClient, 11650, {
    type: 1,
    msg_type: "",
    only_msg_id: onlyMsgId,
    msg_info: "",
    channel: 1,
    guild_id: "0~0",
  });
  assert.equal(liked.reply.res, 1);
  const likedHistory = await call(env, aliceClient, 11602, {});
  assert.equal(likedHistory.reply.m2s3g_list[0].likes.length, 1);
  assert.equal(idOf(likedHistory.reply.m2s3g_list[0].likes[0].player_id), alice.id);

  // 私聊：只有 Alice/Bob 可互相看到
  const privateSent = await call(env, aliceClient, 11601, {
    c2h3annel: 5,
    t2a3r_player_id: bob.id,
    t2a3r_srv_id: 0,
    m2s3g: "悄悄话",
  });
  assert.equal(privateSent.reply.c2o3de, 1);
  const bobPrivate = await call(env, bobClient, 11602, {});
  assert.equal(bobPrivate.reply.m2s3g_list.some((m) => m.m2s3g === "悄悄话" && m.c2h3annel === 5), true);
  assert.equal(bobPrivate.reply.p2r3ivate_tar.length, 2);
  assert.ok(bobPrivate.reply.p2r3ivate_tar.some((x) => idOf(x.t2a3r_player_id) === alice.id));
  assert.ok(bobPrivate.reply.p2r3ivate_tar.some((x) => idOf(x.t2a3r_player_id) === GM_BOT_ID && x.t2a3r_name === GM_BOT_NAME));

  // 重启后聊天历史仍在
  env = openEnv(dir);
  aliceClient = makeClient(env.store, env.store.getPlayer(alice.id));
  const afterRestart = await call(env, aliceClient, 11602, {});
  assert.equal(afterRestart.reply.m2s3g_list.some((m) => m.m2s3g === "世界频道你好"), true);
  assert.equal(afterRestart.reply.m2s3g_list.some((m) => m.m2s3g === "悄悄话"), true);
});

test("排行榜：15676/15651 公会榜与 15611 玩家榜来自真实角色/公会数据", async (t) => {
  const dir = makeTempDir(t);
  const env = openEnv(dir);
  const alice = addPlayer(env, "alice", "Alice", 1);
  const bob = addPlayer(env, "bob", "Bob", 2);
  const aliceClient = makeClient(env.store, alice);
  const bobClient = makeClient(env.store, bob);

  const ac = await call(env, aliceClient, 15303, {
    n2a3me: "甲公会",
    b2o3ard: "",
    f2l3ag_id: 1,
    l2e3v: 1,
    t2y3pe: 1,
  });
  assert.equal(ac.reply.r2e3s, 1);
  const bc = await call(env, bobClient, 15303, {
    n2a3me: "乙公会",
    b2o3ard: "",
    f2l3ag_id: 2,
    l2e3v: 1,
    t2y3pe: 1,
  });
  assert.equal(bc.reply.r2e3s, 1);

  const donate = await call(env, bobClient, 15325, { c2o3unt: 5 });
  assert.equal(donate.reply.r2e3s, 1);

  const guildRank = await call(env, aliceClient, 15676, {});
  assert.equal(guildRank.reply.l2i3st.length, 2);
  assert.equal(guildRank.reply.l2i3st[0].g2u3ild_name, "乙公会", "捐献更多的乙公会排第一");
  assert.equal(guildRank.reply.l2i3st[1].g2u3ild_name, "甲公会");
  assert.equal(guildRank.reply.l2i3st[0].r2a3nk, 1);
  assert.equal(guildRank.reply.s2e3lf_guild_name, "甲公会");
  assert.equal(guildRank.reply.s2e3lf_rank, 2);

  const guildPoints = await call(env, aliceClient, 15651, {});
  assert.equal(guildPoints.reply.l2i3st.length, 2);
  assert.equal(guildPoints.reply.s2e3lf_rank, 2);

  const playerRank = await call(env, aliceClient, 15611, { i2s3_self: 0 });
  assert.equal(playerRank.reply.m2e3m_list.length, 2);
  assert.equal(
    playerRank.reply.m2e3m_list.map((p) => idOf(p.i2d)).sort((a, b) => a - b).join(","),
    [alice.id, bob.id].sort((a, b) => a - b).join(","),
  );
  assert.equal(playerRank.reply.m2e3m_list[0].r2a3nk, 1);

  const city = await call(env, aliceClient, 15650, {});
  assert.equal(city.reply.g2u3ild_rank, 2);
  assert.ok(city.reply.p2l3ayer_rank >= 1);
});

test("注册检查：只注册社交语义 id；不碰 ws-auth/10003；所有已注册回包可按协议表编解码", async (t) => {
  const dir = makeTempDir(t);
  const env = openEnv(dir);
  const player = addPlayer(env, "solo", "Solo", 1);
  const client = makeClient(env.store, player);

  for (const id of WS_AUTH_IDS) {
    assert.equal(env.dispatch.handlers.has(id), false, `不得注册 ws-auth/10003: ${id}`);
  }

  const registered = [...env.dispatch.handlers.keys()].sort((a, b) => a - b);
  const allowed = (id) =>
    groups.social.includes(id) || (id >= 15000 && id <= 15015) || (id >= 15300 && id <= 15346);
  for (const id of registered) {
    assert.ok(allowed(id), `registered id ${id} must belong to social ownership`);
    assert.ok(["implemented", "partial"].includes(env.dispatch.statusOf(id)));
    const meta = env.dispatch.metas.get(id);
    assert.ok(
      meta && (meta.path === "systems/social/index.js" || meta.path === "systems/social/mainline.js" || meta.path === "systems/social/city.js" || meta.path === "systems/social/travel.js"),
      `social handler meta.path 应为 social/index.js、social/mainline.js、social/city.js 或 social/travel.js，实际 ${meta && meta.path}`,
    );
    assert.ok(protocol.c1tos2.has(id), `registered id ${id} must be sendable by client`);
    assert.ok(protocol.s1toc2.has(id), `registered id ${id} must have S→C schema`);
  }

  // 每个注册 handler 用协议默认请求跑一遍，确认不抛异常且回包 schema 合法可编码。
  // （用单独的 client，避免前面写操作干扰；此玩家没有公会/好友，正好覆盖空状态分支。）
  for (const id of registered) {
    const result = await call(env, client, id, {});
    assert.ok(result.reply, `id ${id} replied`);
  }
});

test("cleanupDeletedPlayers 移除已删角色的社交快照、公会成员与好友引用", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-social-del-"));
  try {
    const env = openEnv(dir);
    const alice = addPlayer(env, "810001", "AliceDel", 1);
    const bob = addPlayer(env, "810002", "BobKeep", 1);
    const cA = makeClient(env.store, alice);
    const cB = makeClient(env.store, bob);

    const created = await call(env, cA, 15303, { n2a3me: "清场会", b2o3ard: "", f2l3ag_id: 1, t2y3pe: 0, l2e3v: 1 });
    assert.equal(created.reply.r2e3s, 1);
    const gid = idOf((await call(env, cA, 15300)).reply.g2u3ild_id);
    await call(env, cB, 15304, { i2d: gid });
    await call(env, cA, 15313, { p2l3ayer_id: bob.id, t2y3pe: 1 });
    await call(env, cB, 15002, { p2l3ayer_id: alice.id });
    await call(env, cA, 15006, { p2l3ayer_id: bob.id, t2y3pe: 1 });

    env.store.deleteAccount("810001");
    const stats = cleanupDeletedPlayers(env.store, [alice.id]);
    assert.equal(stats.removed, 1);
    assert.equal(stats.guildsUpdated, 1);

    const search = await call(env, cB, 15011, { n2a3me: "AliceDel" });
    assert.equal(search.reply.c2o3de, 0);
    const members = await call(env, cB, 15301, { g2u3ild_id: gid });
    assert.equal(members.reply.m2e3mbers.length, 1);
    assert.equal(idOf(members.reply.m2e3mbers[0].p2l3ayer_id), bob.id);
    const friends = await call(env, cB, 15000);
    assert.equal(friends.reply.l2i3st.length, 1);
    assert.equal(idOf(friends.reply.l2i3st[0].p2l3ayer_id), GM_BOT_ID);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("13000 修复：无公会时返回合法 b2u3ild_level=1（对应 g4u5ild_build_cfg[2][1]），13005/13006 为 implemented", async (t) => {
  const dir = makeTempDir(t);
  const env = openEnv(dir, { useRealConfig: true });
  const solo = addPlayer(env, "g13000", "SoloGuildless", 1);
  const cSolo = makeClient(env.store, solo);
  const cfg2 = realConfig.get("g4u5ild_build_cfg")["2"];

  const r0 = await call(env, cSolo, 13000, {});
  assert.ok(r0.reply.b2u3ild_level >= 1, "guildless b2u3ild_level must be >= 1");
  assert.ok(cfg2[String(r0.reply.b2u3ild_level)], "g4u5ild_build_cfg[2][b2u3ild_level] must exist");
  assert.ok(typeof cfg2[String(r0.reply.b2u3ild_level)].r2e3ward === "string");
  assert.equal(r0.reply.r2e3ward_type, 1);

  const r6 = await call(env, cSolo, 13006, {});
  assert.equal(r6.reply.b2u3ild_level, 1);
  assert.equal(env.dispatch.statusOf(13005), "implemented");
  assert.equal(env.dispatch.statusOf(13006), "implemented");
  assert.equal(env.dispatch.statusOf(13000), "implemented");

  // 建会后验证 joinDays 修复（刚加入应命中 1-2 天 7000 比例，而不是被 ms-sec 误算为 10000）
  await call(env, cSolo, 15303, { n2a3me: "比例测试会", b2o3ard: "", f2l3ag_id: 1, l2e3v: 1, t2y3pe: 0 });
  const rIn = await call(env, cSolo, 13000, {});
  assert.equal(rIn.reply.d2a3y_ratio, 7000);
  assert.equal(rIn.reply.r2a3nk_ratio, 450);
  const r5 = await call(env, cSolo, 13005, {});
  assert.equal(r5.reply.l2i3st.length, 1);
  assert.equal(r5.reply.l2i3st[0].d2a3y_ratio, 7000);
  assert.equal(r5.reply.l2i3st[0].r2a3nk_ratio, 450);
});

test("多客户端 hub 实时推送：聊天/好友/公会/在线状态 + 周结算调度器", async (t) => {
  const dir = makeTempDir(t);
  const env = openEnv(dir, { withHub: true, withScheduler: true, useRealConfig: true });
  const alice = addPlayer(env, "h_alice", "Alice", 1);
  const bob = addPlayer(env, "h_bob", "Bob", 2);
  const carol = addPlayer(env, "h_carol", "Carol", 1);
  const cA = makeClient(env.store, alice);
  const cB = makeClient(env.store, bob);
  const cC = makeClient(env.store, carol);
  env.hub.attach(cA);
  env.hub.attach(cB);
  env.hub.attach(cC);

  // 世界聊天 11601 -> 全员各收到一次 11606
  cB.sent.length = 0;
  cC.sent.length = 0;
  const wRes = await call(env, cA, 11601, { c2h3annel: 1, t2a3r_player_id: "0~0", m2s3g: "全服广播" });
  assert.equal(wRes.reply.c2o3de, 1);
  assert.equal(wRes.pushes.filter((p) => p.id === 11606).length, 1);
  assert.equal(validateSent(cB.sent).filter((m) => m.id === 11606 && m.decoded.m2s3g === "全服广播").length, 1);
  assert.equal(validateSent(cC.sent).filter((m) => m.id === 11606 && m.decoded.m2s3g === "全服广播").length, 1);

  // 私聊 11601(channel=5) -> 仅发送者与目标收到 11606
  cB.sent.length = 0;
  cC.sent.length = 0;
  await call(env, cA, 11601, { c2h3annel: 5, t2a3r_player_id: bob.id, m2s3g: "只给Bob" });
  assert.equal(validateSent(cB.sent).filter((m) => m.id === 11606 && m.decoded.m2s3g === "只给Bob").length, 1);
  assert.equal(cC.sent.filter((m) => m.id === 11606).length, 0);

  // 好友申请/同意/赠礼/删除 实时推送 + 在线状态
  cB.sent.length = 0;
  await call(env, cA, 15002, { p2l3ayer_id: bob.id });
  assert.ok(validateSent(cB.sent).some((m) => m.id === 15004 && idOf(m.decoded.p2l3ayer_id) === alice.id));
  cA.sent.length = 0;
  await call(env, cB, 15006, { p2l3ayer_id: alice.id, t2y3pe: 1 });
  assert.ok(validateSent(cA.sent).some((m) => m.id === 15001 && m.decoded.t2y3pe === 1 && idOf(m.decoded.l2i3st[0].p2l3ayer_id) === bob.id));
  const fListOn = await call(env, cA, 15000, {});
  assert.equal(fListOn.reply.l2i3st.find((x) => idOf(x.p2l3ayer_id) === bob.id).i2s3_online, 1);
  env.hub.detach(cB);
  const fListOff = await call(env, cA, 15000, {});
  assert.equal(fListOff.reply.l2i3st.find((x) => idOf(x.p2l3ayer_id) === bob.id).i2s3_online, 0);
  env.hub.attach(cB);

  cB.sent.length = 0;
  await call(env, cA, 15013, { l2i3st: [{ p2l3ayer_id: bob.id }], k2f3_list: [] });
  assert.ok(validateSent(cB.sent).some((m) => m.id === 15015 && idOf(m.decoded.p2l3ayer_id) === alice.id));

  cA.sent.length = 0;
  await call(env, cB, 15009, { l2i3st: [{ p2l3ayer_id: alice.id }], k2f3_list: [] });
  assert.ok(validateSent(cA.sent).some((m) => m.id === 15001 && m.decoded.t2y3pe === 3 && idOf(m.decoded.l2i3st[0].p2l3ayer_id) === bob.id));

  // 公会：申请/同意/频道聊天/公告/改名/捐献/工资/踢人 + 实时在线状态
  await call(env, cA, 15303, { n2a3me: "实时会", b2o3ard: "", f2l3ag_id: 1, l2e3v: 1, t2y3pe: 1 });
  const gid = env.store.getPlayer(alice.id).state.social.guildId;
  cA.sent.length = 0;
  await call(env, cB, 15304, { i2d: gid });
  assert.ok(validateSent(cA.sent).some((m) => m.id === 15312 && m.decoded.l2i3st.length === 1));
  cB.sent.length = 0;
  await call(env, cA, 15313, { p2l3ayer_id: bob.id, t2y3pe: 1 });
  const bobJoinPushes = validateSent(cB.sent);
  assert.ok(bobJoinPushes.some((m) => m.id === 15301));
  assert.ok(bobJoinPushes.some((m) => m.id === 15300 && idOf(m.decoded.g2u3ild_id) === gid && m.decoded.p2o3st === 10));

  // 公会聊天 11601(channel=4) -> 仅公会成员收到，Carol 收不到
  cB.sent.length = 0;
  cC.sent.length = 0;
  await call(env, cA, 11601, { c2h3annel: 4, t2a3r_player_id: "0~0", m2s3g: "公会内部消息" });
  assert.equal(validateSent(cB.sent).filter((m) => m.id === 11606 && m.decoded.m2s3g === "公会内部消息").length, 1);
  assert.equal(cC.sent.filter((m) => m.id === 11606).length, 0);

  // 改名/公告/捐献/工资 -> 成员收到实时推送
  cB.sent.length = 0;
  await call(env, cA, 15317, { n2a3me: "新实时会" });
  assert.ok(validateSent(cB.sent).some((m) => m.id === 15300 && m.decoded.n2a3me === "新实时会" && m.decoded.p2o3st === 10));
  cB.sent.length = 0;
  await call(env, cA, 15318, { n2o3tice: "新公告" });
  assert.ok(validateSent(cB.sent).some((m) => m.id === 15300 && m.decoded.n2a3me === "新实时会"));
  cB.sent.length = 0;
  await call(env, cA, 15325, { c2o3unt: 4 });
  assert.ok(validateSent(cB.sent).some((m) => m.id === 15324 && m.decoded.s2a3crifice_num === 4));
  cB.sent.length = 0;
  await call(env, cA, 13004, { p2l3ayer_id: alice.id, r2e3ward_type: 2 });
  assert.ok(validateSent(cB.sent).some((m) => m.id === 13004 && m.decoded.r2e3ward_type === 2));

  // 在线状态校验（15301）
  env.hub.detach(cB);
  const memOff = await call(env, cA, 15301, { g2u3ild_id: 0 });
  assert.equal(memOff.reply.m2e3mbers.find((m) => idOf(m.p2l3ayer_id) === bob.id).s2t3atus, 0);
  env.hub.attach(cB);
  const memOn = await call(env, cA, 15301, { g2u3ild_id: 0 });
  assert.equal(memOn.reply.m2e3mbers.find((m) => idOf(m.p2l3ayer_id) === bob.id).s2t3atus, 1);

  // 周结算任务已注册且归档/重置/推送
  assert.ok(env.scheduler.listJobs().includes("social-guild-weekly-reset"));
  cA.sent.length = 0;
  cB.sent.length = 0;
  const resetRes = runGuildWeeklyReset(env.store, env.hub, protocol, { weekKey: "W_PREV", nowSec: 1700000000 });
  assert.equal(resetRes.guildsReset, 1);
  assert.equal(resetRes.membersReset, 2);
  const acc = env.store.getAccount("__xk_social_system__");
  const gAfter = acc.xkSocialDb.guilds[String(gid)];
  assert.equal(gAfter.donations, 0);
  assert.equal(gAfter.claims.length, 0);
  assert.equal(gAfter.lastWeekArchive.donations, 4);
  assert.equal(gAfter.weeklyHistory.length, 1);
  assert.ok(validateSent(cA.sent).some((m) => m.id === 15324 && m.decoded.s2a3crifice_num === 0));
  assert.ok(validateSent(cB.sent).some((m) => m.id === 15301));

  // 踢出成员 -> 目标收到 15369
  cB.sent.length = 0;
  await call(env, cA, 15308, { p2l3ayer_id: bob.id });
  assert.ok(validateSent(cB.sent).some((m) => m.id === 15369 && m.decoded.t2y3pe === 1));
});

test("OpenPixelCityServer：永久好友不可删除/拉黑、搜索命中、私聊拦截执行 GM 指令且隔离持久化", async (t) => {
  const dir = makeTempDir(t);
  let env = openEnv(dir, { withHub: true, useRealConfig: true });
  const alice = addPlayer(env, "gm_alice", "Alice", 1);
  const bob = addPlayer(env, "gm_bob", "Bob", 2);
  let cA = makeClient(env.store, alice);
  let cB = makeClient(env.store, bob);
  env.hub.attach(cA);
  env.hub.attach(cB);

  // 1) 15000 恒含 GM_BOT_ID，且有效 officer/show，不进入排行榜/玩家索引
  const f0 = await call(env, cA, 15000, {});
  const bot = f0.reply.l2i3st.find((x) => idOf(x.p2l3ayer_id) === GM_BOT_ID);
  assert.ok(bot);
  assert.equal(bot.n2a3me, GM_BOT_NAME);
  assert.equal(bot.i2s3_online, 1);
  assert.ok(bot.o2f3ficer >= 1);
  assert.ok(bot.s2h3ow.some((s) => s.k2e3y === 3 && s.v2a3l !== "0" && s.v2a3l !== ""));
  const rank = await call(env, cA, 15611, { i2s3_self: 0 });
  assert.equal(rank.reply.m2e3m_list.some((x) => idOf(x.i2d) === GM_BOT_ID), false);
  assert.equal(env.store.getPlayer(GM_BOT_ID), null);

  // 2) 添加/拉黑/删除保护；混合批量删除删除 Bob 但保留并拒绝删除 GM_BOT_ID
  const addBot = await call(env, cA, 15002, { p2l3ayer_id: GM_BOT_ID });
  assert.equal(addBot.reply.c2o3de, 0);
  assert.equal(addBot.reply.m2s3g, `${GM_BOT_NAME} 已是你的好友`);

  const blockBot = await call(env, cA, 15008, { p2l3ayer_id: GM_BOT_ID });
  assert.equal(blockBot.reply.c2o3de, 0);
  assert.equal(blockBot.reply.m2s3g, `${GM_BOT_NAME} 不可删除`);

  await call(env, cA, 15002, { p2l3ayer_id: bob.id });
  await call(env, cB, 15006, { p2l3ayer_id: alice.id, t2y3pe: 1 });
  cA.sent.length = 0;
  const mixedDel = await call(env, cA, 15009, {
    l2i3st: [{ p2l3ayer_id: bob.id }, { p2l3ayer_id: GM_BOT_ID }],
    k2f3_list: [],
  });
  assert.equal(mixedDel.reply.c2o3de, 0);
  assert.equal(mixedDel.reply.m2s3g, `${GM_BOT_NAME} 不可删除`);
  assert.ok(mixedDel.pushes.some((p) => p.id === 15001 && p.decoded.t2y3pe === 3 && idOf(p.decoded.l2i3st[0].p2l3ayer_id) === bob.id));
  const fAfter = await call(env, cA, 15000, {});
  assert.equal(fAfter.reply.l2i3st.some((x) => idOf(x.p2l3ayer_id) === bob.id), false);
  assert.equal(fAfter.reply.l2i3st.some((x) => idOf(x.p2l3ayer_id) === GM_BOT_ID), true);

  // 3) 15011 搜索关键词命中
  for (const kw of ["OpenPixelCityServer", "openpixel", "gm", String(GM_BOT_ID), "助手", "服务器"]) {
    const s = await call(env, cA, 15011, { n2a3me: kw });
    assert.equal(s.reply.c2o3de, 1, `search ${kw} should hit`);
    assert.equal(idOf(s.reply.p2l3ayer_id), GM_BOT_ID);
    assert.equal(s.reply.n2a3me, GM_BOT_NAME);
  }

  // 4) 11601 私聊拦截：echo + GM 回复 + 状态同步 + 重启持久化 + 对其他玩家隔离
  const helpRes = await call(env, cA, 11601, {
    c2h3annel: 5,
    t2a3r_player_id: GM_BOT_ID,
    t2a3r_srv_id: 0,
    m2s3g: "help",
  });
  assert.equal(helpRes.reply.c2o3de, 1);
  const echo = helpRes.pushes.find((p) => p.id === 11606 && idOf(p.decoded.p2l3ayer_id) === alice.id);
  const replies = helpRes.pushes.filter((p) => p.id === 11606 && idOf(p.decoded.p2l3ayer_id) === GM_BOT_ID);
  assert.ok(echo, "must echo player message via 11606");
  assert.equal(echo.decoded.m2s3g, "help");
  assert.equal(echo.decoded.only_msg_id, "");
  assert.equal(idOf(echo.decoded.t2a3r_player_id), GM_BOT_ID);
  assert.ok(replies.length >= 1, "must push bot reply chunk(s) via 11606");
  for (const r of replies) {
    assert.equal(r.decoded.n2a3me, GM_BOT_NAME);
    assert.equal(r.decoded.only_msg_id, "");
    assert.equal(r.decoded.likes.length, 0);
    assert.equal(r.decoded.c2h3annel, 5);
    assert.equal(idOf(r.decoded.t2a3r_player_id), alice.id);
    assert.ok(r.decoded.o2f3ficer >= 1);
    assert.ok(Buffer.byteLength(r.decoded.m2s3g, "utf8") <= 2000);
  }

  // 货币命令执行并回推同步包
  const goldRes = await call(env, cA, 11601, {
    c2h3annel: 5,
    t2a3r_player_id: GM_BOT_ID,
    t2a3r_srv_id: 0,
    m2s3g: "/gold 500",
  });
  assert.equal(goldRes.reply.c2o3de, 1);
  assert.ok(goldRes.pushes.some((p) => p.id !== 11606), "gold command should emit state sync push");
  assert.ok(goldRes.pushes.some((p) => p.id === 11606 && idOf(p.decoded.p2l3ayer_id) === GM_BOT_ID));

  // 重启后 11602 仍保留私聊记录，且仅 Alice 可见
  env = openEnv(dir, { withHub: true, useRealConfig: true });
  cA = makeClient(env.store, env.store.getPlayer(alice.id));
  cB = makeClient(env.store, env.store.getPlayer(bob.id));
  const histA = await call(env, cA, 11602, {});
  assert.ok(histA.reply.m2s3g_list.some((m) => idOf(m.p2l3ayer_id) === alice.id && idOf(m.t2a3r_player_id) === GM_BOT_ID && m.m2s3g === "help"));
  assert.ok(histA.reply.m2s3g_list.some((m) => idOf(m.p2l3ayer_id) === GM_BOT_ID && idOf(m.t2a3r_player_id) === alice.id));
  assert.ok(histA.reply.p2r3ivate_tar.some((x) => idOf(x.t2a3r_player_id) === GM_BOT_ID && x.t2a3r_name === GM_BOT_NAME));
  const histB = await call(env, cB, 11602, {});
  assert.equal(histB.reply.m2s3g_list.some((m) => idOf(m.p2l3ayer_id) === GM_BOT_ID || idOf(m.t2a3r_player_id) === GM_BOT_ID), false);
  assert.ok(histB.reply.p2r3ivate_tar.some((x) => idOf(x.t2a3r_player_id) === GM_BOT_ID));
});
