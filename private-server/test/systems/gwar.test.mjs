// systems/guildwar/gwar.js 测试：真实 codec + 真实配置表 + 临时 store + 真实 dispatcher
// 覆盖全部 31 条协议 ID 的编解码往返校验、跨模块状态变更、幂等防刷、社交公会只读集成与重启持久化。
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
import gwar from "../../src/systems/guildwar/gwar.js";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(HERE, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");
const protocol = loadProtocol(PROTO_PATH);
const realConfig = await loadConfigs(PROJECT_ROOT);

const ALL_IDS = [
  15405, 15406, 15407, 15408, 15409, 15411, 15412,
  15600, 15601, 15602, 15603, 15604, 15605, 15606,
  15607, 15608, 15609, 15610, 15612, 15613, 15614,
  15631, 15632, 15633, 15635, 15636, 15637, 15638,
  15639, 15640, 15641,
];

function int64Val(v) {
  if (typeof v === "string" && v.includes("~")) {
    const [hi, lo] = v.split("~").map(Number);
    return hi * 4294967296 + lo;
  }
  return Number(v);
}

function makeTempDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-gwar-test-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

async function openEnv(dataDir, config = realConfig) {
  const store = createStore({ dataDir, log: () => {} });
  const hub = createSessionHub({ protocol, store, log: () => {} });
  const scheduler = createScheduler({ log: () => {}, ctx: { store, config, protocol, hub } });
  const dispatch = createDispatcher({ protocol, store, config, hub, scheduler, log: () => {} });
  await gwar.register(dispatch, { protocol, store, config, hub, scheduler, log: () => {} });
  return { store, hub, scheduler, dispatch };
}

function createPlayer(env, uid, name, level = 30) {
  env.store.getOrCreateAccount(uid, { channel: "local" });
  const p = env.store.createPlayer(uid, { name, sex: 1 });
  p.level = level;
  env.store.savePlayer(p);
  return p;
}

function seedSocialGuild(env, guildId, name, members) {
  const acc = env.store.getOrCreateAccount("__xk_social_system__", { system: "social" });
  acc.xkSocialDb = {
    version: 1,
    nextGuildId: guildId + 1,
    nextMessageId: 1,
    guilds: {
      [String(guildId)]: {
        id: guildId,
        name,
        level: 3,
        flagId: 4,
        fc: 25000,
        leaderId: members[0].id,
        members: members.map((m, idx) => ({
          playerId: m.id,
          post: idx === 0 ? 100 : 20,
          joinTime: 1700000000,
          value: 0,
        })),
      },
    },
    players: Object.fromEntries(
      members.map((m) => [String(m.id), { id: m.id, name: m.name, level: m.level, fc: 5000, guildId }]),
    ),
    messages: [],
    reports: [],
    feedbacks: [],
  };
  env.store.saveAccount(acc);
  for (const m of members) {
    const live = env.store.getPlayer(m.id);
    live.state = live.state || {};
    live.state.social = { ...(live.state.social || {}), guildId, guildName: name };
    env.store.savePlayer(live);
  }
  return structuredClone(acc.xkSocialDb);
}

function makeSession(store, playerId) {
  const live = store.getPlayer(playerId);
  return {
    uid: live.uid,
    account: store.getAccount(live.uid),
    playerId: live.id,
    player: live,
    sent: [],
    send(id, data) {
      this.sent.push({ id, data });
    },
  };
}

async function call(env, session, id, reqData = {}) {
  const cFields = protocol.c1tos2.get(id) || [];
  const reqBytes = encodeFields(cFields, reqData);
  const csFrame = buildCSFrame(id, reqBytes);
  const parsedCs = parseCSFrame(csFrame);
  assert.ok(parsedCs, `CS frame parse failed for ${id}`);
  assert.equal(parsedCs.id, id, `CS round-trip id mismatch for ${id}`);
  const decodedReq = decodeFields(cFields, parsedCs.payload);
  const before = session.sent.length;
  await env.dispatch.invoke(session, id, decodedReq);
  const msgs = session.sent.slice(before);
  assert.ok(msgs.length >= 1, `Expected at least 1 response for protocol ${id}`);
  const decoded = [];
  for (const m of msgs) {
    const sFields = protocol.s1toc2.get(m.id);
    assert.ok(sFields, `Missing s1toc2 schema for ${m.id}`);
    const respBytes = encodeFields(sFields, m.data);
    const scFrame = buildSCFrame(m.id, respBytes);
    const parsedSc = parseSCFrame(scFrame);
    assert.ok(parsedSc, `SC frame parse failed for ${m.id}`);
    assert.equal(parsedSc.id, m.id, `SC round-trip id mismatch for ${m.id}`);
    const decodedResp = decodeFields(sFields, parsedSc.codec);
    decoded.push({ id: m.id, data: decodedResp });
  }
  const reply = decoded.find((m) => m.id === id);
  assert.ok(reply, `Expected direct reply for protocol ${id}`);
  return { reply: reply.data, all: decoded };
}

test("registers all 31 protocol IDs with honest status and path, skipping unreferenced 18324/18437/22808", async (t) => {
  const env = await openEnv(makeTempDir(t));
  const list = env.dispatch.list();
  for (const id of ALL_IDS) {
    assert.ok(env.dispatch.handlers.has(id), `Missing handler for ${id}`);
    const entry = list.find((x) => x.id === id);
    assert.equal(entry.path, "systems/guildwar/gwar.js");
    assert.equal(entry.status, "implemented", `Expected ${id} to be implemented`);
  }
  for (const skipId of [18324, 18437, 22808]) {
    assert.equal(env.dispatch.handlers.has(skipId), false, `Expected ${skipId} not to be registered by gwar.js`);
  }
});

test("all 31 protocols round-trip encode/decode cleanly for solo guildless player", async (t) => {
  const env = await openEnv(makeTempDir(t));
  const p = createPlayer(env, "solo1", "孤狼测试", 25);
  const s = makeSession(env.store, p.id);

  const sampleReqs = {
    15412: { i2d: 1 },
    15602: { p2o3int_id: 1, i2s3_self: 1 },
    15603: { p2o3int_id: 1, i2s3_self: 1 },
    15604: { i2s3_self: 0 },
    15605: { i2s3_self: 0 },
    15606: { p2o3int_id: 1, c2a3mp_type: 1, a2t3k_type: 1 },
    15612: { s2t3ep: 2 },
    15633: { t2a3r_id: p.id, g2u3ild_pos: 2 },
    15636: { g2u3ild_id: 910001, n2u3m: 10 },
    15638: { s2t3age: 3, r2o3om: 1, c2l3ient: 1 },
    15641: { g2u3ild_id: 910001 },
  };

  for (const id of ALL_IDS) {
    const res = await call(env, s, id, sampleReqs[id] || {});
    assert.ok(res.reply && typeof res.reply === "object", `Invalid reply for ${id}`);
  }

  // 孤狼玩家查看自身资料时保留会长职位 p2o3st === 100；无效场次返回空对阵
  const soloInfo = (await call(env, s, 15641, { g2u3ild_id: 0 })).reply;
  assert.equal(soloInfo.l2i3st.length, 1);
  assert.equal(soloInfo.l2i3st[0].p2o3st, 100);
  const badMatch = (await call(env, s, 15638, { s2t3age: 99, r2o3om: 99, c2l3ient: 2 })).reply;
  assert.equal(badMatch.c2l3ient, 2);
  assert.equal(int64Val(badMatch.w2i3n_id), 0);
  assert.equal(badMatch.g2u3ild.length, 0);
  assert.equal(badMatch.r2e3cord.length, 0);
});

test("guild boss challenge, top-2 scoring, chest claim idempotency, daily limit, and ranking", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const p1 = createPlayer(env, "u1", "会长", 40);
  const p2 = createPlayer(env, "u2", "副会", 35);
  const socialBefore = seedSocialGuild(env, 77, "黎明之翼", [p1, p2]);
  const s1 = makeSession(env.store, p1.id);

  const info0 = (await call(env, s1, 15405)).reply;
  assert.equal(info0.t2i3mes, 0);
  assert.equal(info0.t2o3tal_times, 10);
  assert.equal(int64Val(info0.l2i3st[0].g2u3ild_id), 77);
  assert.equal(info0.l2i3st[0].n2a3me, "黎明之翼");
  assert.ok(info0.b2o3ss_id >= 1 && info0.b2o3ss_id <= 8);
  assert.equal(info0.e2n3d_sec - info0.s2t3art_sec, 5 * 86400);

  // 未挑战前领取伤害档位应失败；跨周期档位(id=21)与非法ID应拒绝
  const failClaim = (await call(env, s1, 15412, { i2d: 1 })).reply;
  assert.equal(failClaim.c2o3de, 0);
  assert.equal((await call(env, s1, 15412, { i2d: 0 })).reply.c2o3de, 0);
  assert.equal((await call(env, s1, 15412, { i2d: 99999 })).reply.c2o3de, 0);

  // 挑战3次，验证 Top2 计分、15410 推送、日志与奖励
  const hurts = [];
  for (let i = 0; i < 3; i++) {
    const { reply, all } = await call(env, s1, 15409);
    assert.equal(reply.c2o3de, 1);
    const push = all.find((m) => m.id === 15410);
    assert.ok(push, "Expected 15410 battle push after 15409");
    assert.equal(push.data.o2b3jects[1].h2e3ros[0].b2o3ss, 1);
    hurts.push(int64Val(push.data.h2u3rt));
  }
  // 即使伤害足够，非当前周期(8-14天)档位 id=21 也必须拒绝
  assert.equal((await call(env, s1, 15412, { i2d: 21 })).reply.c2o3de, 0);
  const expectedTop2 = [...hurts].sort((a, b) => b - a).slice(0, 2).reduce((a, b) => a + b, 0);
  const info1 = (await call(env, s1, 15405)).reply;
  assert.equal(info1.t2i3mes, 3);
  assert.equal(int64Val(info1.m2y3_score), expectedTop2);
  assert.equal(int64Val(info1.l2i3st[0].s2c3ore), expectedTop2);

  // 领取首档奖励成功并幂等拦截重复领取
  const donateBefore = env.store.getPlayer(p1.id).state.core.currency.d2o3nate;
  const okClaim = (await call(env, s1, 15412, { i2d: 1 })).reply;
  assert.equal(okClaim.c2o3de, 1);
  assert.equal(okClaim.i2d, 1);
  const donateAfter = env.store.getPlayer(p1.id).state.core.currency.d2o3nate;
  assert.equal(donateAfter - donateBefore, 500);
  const dupClaim = (await call(env, s1, 15412, { i2d: 1 })).reply;
  assert.equal(dupClaim.c2o3de, 0);

  const logs = (await call(env, s1, 15407)).reply;
  assert.equal(logs.l2o3g_list.length, 3);
  const mLogs = (await call(env, s1, 15408)).reply;
  assert.ok(mLogs.l2i3st.length >= 1);
  const ranks = (await call(env, s1, 15406)).reply;
  assert.ok(ranks.l2i3st.some((r) => int64Val(r.g2u3ild_id) === 77));

  const winRes = (await call(env, s1, 15411)).reply;
  assert.equal(winRes.i2s3_windows, 1);

  // 耗尽每日10次后拒绝继续挑战
  for (let i = 3; i < 10; i++) {
    assert.equal((await call(env, s1, 15409)).reply.c2o3de, 1);
  }
  const overRes = (await call(env, s1, 15409)).reply;
  assert.equal(overRes.c2o3de, 0);

  // 社交系统 DB 绝未被修改
  const socialAfter = env.store.getAccount("__xk_social_system__").xkSocialDb;
  assert.deepEqual(socialAfter, socialBefore);
});

test("guild war map, trial/save/attack, logs, rewards, arena sort/guess, and restart persistence", async (t) => {
  const dir = makeTempDir(t);
  let env = await openEnv(dir);
  const p1 = createPlayer(env, "w1", "战神一号", 50);
  const p2 = createPlayer(env, "w2", "战神二号", 45);
  seedSocialGuild(env, 88, "龙骧军团", [p1, p2]);
  let s1 = makeSession(env.store, p1.id);

  // 1) 公会战赛季与地图
  const season0 = (await call(env, s1, 15600)).reply;
  assert.equal(season0.s2t3ate, 2);
  assert.equal(season0.s2t3ep, 1);
  const map0 = (await call(env, s1, 15601)).reply;
  assert.equal(map0.a2t3k_count, 3);
  assert.equal(map0.t2r3y_count, 3);
  assert.equal(map0.o2b3ject_list.length, 2);
  assert.equal(map0.o2b3ject_list[0].p2o3int_list.length, 30);

  // 查看敌方据点
  const pt = (await call(env, s1, 15602, { p2o3int_id: 30, i2s3_self: 1 })).reply;
  assert.equal(pt.p2o3int_id, 30);
  assert.ok(pt.h2e3ro_list.length > 0);
  assert.ok(pt.h2e3ro_list.every((h) => h.p2o3s >= 1 && h.p2o3s <= 6));

  // 演练进攻（a2t3k_type=0）只扣演练次数，不扣正式次数；非法 a2t3k_type 拒绝
  assert.equal((await call(env, s1, 15606, { p2o3int_id: 30, c2a3mp_type: 1, a2t3k_type: 2 })).reply.r2e3s, 0);
  const tryRes = await call(env, s1, 15606, { p2o3int_id: 30, c2a3mp_type: 1, a2t3k_type: 0 });
  assert.equal(tryRes.reply.r2e3s, 1);
  const tryPush = tryRes.all.find((m) => m.id === 15607);
  assert.ok(tryPush);
  assert.equal(tryPush.data.o2b3jects[1].h2e3ros[0].b2o3ss, 0);
  const mapAfterTry = (await call(env, s1, 15601)).reply;
  assert.equal(mapAfterTry.a2t3k_count, 3);
  assert.equal(mapAfterTry.t2r3y_count, 2);

  // 确认保存演练战果（15608），重复提交幂等（不重复扣次数也不重复发币）
  const saveRes = (await call(env, s1, 15608)).reply;
  assert.equal(saveRes.r2e3s, 1);
  const coinAfterFirstSave = env.store.getPlayer(p1.id).state.core.currency.g2u3ild_race_coin;
  assert.ok(coinAfterFirstSave >= 70);
  const saveDup = (await call(env, s1, 15608)).reply;
  assert.equal(saveDup.r2e3s, 1);
  assert.equal(env.store.getPlayer(p1.id).state.core.currency.g2u3ild_race_coin, coinAfterFirstSave);
  const mapAfterSave = (await call(env, s1, 15601)).reply;
  assert.equal(mapAfterSave.a2t3k_count, 2);

  // 正式进攻（a2t3k_type=1），并校验单独拉取 15607 返回实时剩余次数
  const atkRes = await call(env, s1, 15606, { p2o3int_id: 29, c2a3mp_type: 2, a2t3k_type: 1 });
  assert.equal(atkRes.reply.r2e3s, 1);
  assert.ok(atkRes.all.some((m) => m.id === 15607));
  const lastBattle = (await call(env, s1, 15607)).reply;
  assert.equal(lastBattle.a2t3k_count, 1);
  assert.equal(lastBattle.t2r3y_count, 2);
  const defLogs = (await call(env, s1, 15603, { p2o3int_id: 29, i2s3_self: 1 })).reply;
  assert.ok(defLogs.l2o3g_list.length >= 1);
  const memLogs = (await call(env, s1, 15604, { i2s3_self: 0 })).reply;
  assert.equal(memLogs.l2o3g_list.length, 1);
  const flatLogs = (await call(env, s1, 15605, { i2s3_self: 0 })).reply;
  assert.equal(flatLogs.l2o3g_list.length, 2);

  // 越界段位(s2t3ep=20)必须拒绝（不可被 clamp 成 15）；达成星数后领取成功且幂等
  assert.equal((await call(env, s1, 15612, { s2t3ep: 20 })).reply.r2e3s, 0);
  assert.equal((await call(env, s1, 15612, { s2t3ep: 2 })).reply.r2e3s, 0);
  const gwAcc = env.store.getAccount("__xk_guildwar_system__");
  gwAcc.guildwarDb.war.guilds["g_88"].star = 400;
  env.store.saveAccount(gwAcc);
  assert.equal((await call(env, s1, 15612, { s2t3ep: 2 })).reply.r2e3s, 1);
  assert.equal((await call(env, s1, 15612, { s2t3ep: 2 })).reply.r2e3s, 0);

  // 轮次奖励幂等
  assert.equal((await call(env, s1, 15614)).reply.r2e3s, 1);
  assert.equal((await call(env, s1, 15614)).reply.r2e3s, 0);

  // 2) 公会竞技场布阵调整、职位保留、完整签表、多轮战报与竞猜
  const arenaStage = (await call(env, s1, 15640)).reply;
  assert.equal(arenaStage.s2t3age, 3);
  assert.equal(arenaStage.s2t3atus, 1);
  const guilds = (await call(env, s1, 15631)).reply;
  assert.ok(guilds.l2i3st.length >= 2);
  assert.equal(int64Val(guilds.l2i3st[0].g2u3ild_id), 88);

  const sortRes = (await call(env, s1, 15633, { t2a3r_id: p2.id, g2u3ild_pos: 1 })).reply;
  assert.equal(sortRes.r2e3s, 1);
  const lineup = (await call(env, s1, 15632)).reply;
  assert.equal(int64Val(lineup.l2i3st[0].p2l3ayer_id), p2.id);
  assert.equal(lineup.l2i3st[0].g2u3ild_pos, 1);

  // 回归断言：调整出战顺序不得覆盖 15641 中的会长职位 p2o3st === 100
  const info88 = (await call(env, s1, 15641, { g2u3ild_id: 88 })).reply;
  const leaderEntry = info88.l2i3st.find((m) => int64Val(m.i2d) === p1.id);
  const memEntry = info88.l2i3st.find((m) => int64Val(m.i2d) === p2.id);
  assert.equal(leaderEntry.p2o3st, 100);
  assert.equal(memEntry.p2o3st, 20);

  // 完整淘汰赛签表(15639)：8强(stage=3,4场) -> 半决赛(stage=5,2场) -> 季军赛(stage=6,1场) -> 决赛(stage=7,1场)
  const bracket = (await call(env, s1, 15639)).reply;
  const s3 = bracket.l2i3st.filter((m) => m.s2t3age === 3);
  const s5 = bracket.l2i3st.filter((m) => m.s2t3age === 5);
  const s6 = bracket.l2i3st.filter((m) => m.s2t3age === 6);
  const s7 = bracket.l2i3st.filter((m) => m.s2t3age === 7);
  assert.equal(s3.length, 4);
  assert.equal(s5.length, 2);
  assert.equal(s6.length, 1);
  assert.equal(s7.length, 1);
  assert.equal(int64Val(s5[0].b2a3ttle[0].i2d), int64Val(s3[0].w2i3n_id));
  assert.equal(int64Val(s5[0].b2a3ttle[1].i2d), int64Val(s3[1].w2i3n_id));
  assert.equal(int64Val(s7[0].b2a3ttle[0].i2d), int64Val(s5[0].w2i3n_id));
  assert.equal(int64Val(s7[0].b2a3ttle[1].i2d), int64Val(s5[1].w2i3n_id));

  // 多轮车轮战战报(15638)与签表(15639)胜者一致且含真实成员阵容
  const detail = (await call(env, s1, 15638, { s2t3age: 3, r2o3om: 1, c2l3ient: 1 })).reply;
  assert.equal(int64Val(detail.w2i3n_id), int64Val(s3[0].w2i3n_id));
  assert.equal(detail.g2u3ild[0].n2u3m, 2);
  assert.ok(detail.r2e3cord.length >= 2);
  const firstRecId = int64Val(detail.r2e3cord[0].r2e3cord_id);
  assert.ok(firstRecId > 0);
  assert.ok(detail.r2e3cord.every((r) => r.a2k3t_hero.length > 0 && r.d2e3f_hero.length > 0));

  const guess0 = (await call(env, s1, 15635)).reply;
  const targetGuildId = int64Val(guess0.l2i3st[0].g2u3ild_id);
  const otherGuildId = int64Val(guess0.l2i3st[1].g2u3ild_id);
  const startCoin = guess0.c2u3r_num;

  // 支持 int64 字符串入参下注
  const betRes = await call(env, s1, 15636, { g2u3ild_id: `0~${targetGuildId}`, n2u3m: 200 });
  assert.equal(betRes.reply.r2e3s, 1);
  assert.ok(betRes.all.some((m) => m.id === 15642), "Expected 15642 odds push");
  // 不能改押其他公会或超过上限
  assert.equal((await call(env, s1, 15636, { g2u3ild_id: otherGuildId, n2u3m: 100 })).reply.r2e3s, 0);
  assert.equal((await call(env, s1, 15636, { g2u3ild_id: targetGuildId, n2u3m: 5000 })).reply.r2e3s, 0);

  // 即使玩家持有额外竞猜币，累计下注超过 g2u3ess_max_num(1000) 也必须拒绝
  const pLive = env.store.getPlayer(p1.id);
  pLive.state.guildwar.gwar.arena.guessCoin = 2000;
  env.store.savePlayer(pLive);
  assert.equal((await call(env, s1, 15636, { g2u3ild_id: targetGuildId, n2u3m: 900 })).reply.r2e3s, 0);
  pLive.state.guildwar.gwar.arena.guessCoin = startCoin - 200;
  env.store.savePlayer(pLive);

  // 竞猜记录中的胜者标记与签表/战报一致
  const histNow = (await call(env, s1, 15637)).reply;
  assert.equal(histNow.l2i3st.length, 1);
  const winEntry = histNow.l2i3st[0].l2i3st.find((g) => g.i2s3_win === 1);
  assert.equal(int64Val(winEntry.g2u3ild_id), int64Val(detail.w2i3n_id));

  // 3) 模拟重启持久化
  env = await openEnv(dir);
  s1 = makeSession(env.store, p1.id);

  const mapReloaded = (await call(env, s1, 15601)).reply;
  assert.equal(mapReloaded.a2t3k_count, 1);
  assert.equal(mapReloaded.t2r3y_count, 2);
  const lastBattleReloaded = (await call(env, s1, 15607)).reply;
  assert.equal(lastBattleReloaded.a2t3k_count, 1);
  assert.equal(lastBattleReloaded.t2r3y_count, 2);
  const seasonReloaded = (await call(env, s1, 15600)).reply;
  assert.ok(seasonReloaded.g2a3in_first.some((x) => x.s2t3ep === 2));
  const lineupReloaded = (await call(env, s1, 15632)).reply;
  assert.equal(int64Val(lineupReloaded.l2i3st[0].p2l3ayer_id), p2.id);
  const guessReloaded = (await call(env, s1, 15635)).reply;
  assert.equal(guessReloaded.c2u3r_num, startCoin - 200);
  assert.equal(int64Val(guessReloaded.g2u3ess_id), targetGuildId);
  assert.equal(guessReloaded.n2u3m, 200);
  const histReloaded = (await call(env, s1, 15637)).reply;
  assert.equal(histReloaded.l2i3st.length, 1);
  const detailReloaded = (await call(env, s1, 15638, { s2t3age: 3, r2o3om: 1, c2l3ient: 1 })).reply;
  assert.equal(int64Val(detailReloaded.w2i3n_id), int64Val(detail.w2i3n_id));
  assert.equal(int64Val(detailReloaded.r2e3cord[0].r2e3cord_id), firstRecId);
});

test("deleted-role, disbanded-guild, corrupt-record, cross-guild isolation, and v1 bracket migration", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  const p1 = createPlayer(env, "d1", "存活会长", 42);
  const p2 = createPlayer(env, "d2", "已删副会", 38);
  const p3 = createPlayer(env, "d3", "存活成员", 35);
  const outsider = createPlayer(env, "d4", "解散公会孤狼", 30);

  seedSocialGuild(env, 99, "不屈壁垒", [p1, p2, p3]);
  // 构造异常英雄 base_id，应安全回退至配置表合法英雄
  const p1Live = env.store.getPlayer(p1.id);
  p1Live.state = p1Live.state || {};
  p1Live.state.core = p1Live.state.core || {};
  p1Live.state.core.heroes = { list: [{ i2d: 1, b2a3se_id: 99999999, l2e3vel: 42, s2t3ar: 5 }] };
  env.store.savePlayer(p1Live);

  // outsider 指向不存在的已解散公会 777
  const outLive = env.store.getPlayer(outsider.id);
  outLive.state = outLive.state || {};
  outLive.state.social = { guildId: 777, guildName: "已解散公会" };
  env.store.savePlayer(outLive);

  const s1 = makeSession(env.store, p1.id);
  const s2 = makeSession(env.store, p2.id);
  const sOut = makeSession(env.store, outsider.id);

  // 先产生Boss/公会战/竞技场记录
  assert.equal((await call(env, s2, 15409)).reply.c2o3de, 1);
  assert.equal((await call(env, s2, 15606, { p2o3int_id: 30, c2a3mp_type: 1, a2t3k_type: 1 })).reply.r2e3s, 1);
  assert.equal((await call(env, s1, 15633, { t2a3r_id: p2.id, g2u3ild_pos: 1 })).reply.r2e3s, 1);
  await call(env, s1, 15638, { s2t3age: 3, r2o3om: 1, c2l3ient: 1 });

  // 模拟删除 p2 并向共享库/社交库注入空条目与重复站位、旧版 v1 签表
  if (typeof env.store.deletePlayer === "function") {
    env.store.deletePlayer(p2.id);
  } else {
    const p2Acc = env.store.getAccount("d2");
    if (p2Acc) {
      p2Acc.players = [];
      env.store.saveAccount(p2Acc);
    }
    const origGet = env.store.getPlayer.bind(env.store);
    env.store.getPlayer = (id) => (Number(id) === p2.id ? null : origGet(id));
  }
  const socAcc = env.store.getAccount("__xk_social_system__");
  socAcc.xkSocialDb.guilds["99"].members.push(null);
  env.store.saveAccount(socAcc);

  const gwAcc = env.store.getAccount("__xk_guildwar_system__");
  gwAcc.guildwarDb.boss.matchLogs.push(null);
  gwAcc.guildwarDb.war.guilds["g_99"].atkLogs.push(null);
  gwAcc.guildwarDb.war.guilds["g_99"].memberLogs["bad"] = null;
  gwAcc.guildwarDb.arena.guildPos["g_99"] = { [String(p1.id)]: 1, [String(p3.id)]: 1, [String(p2.id)]: 2 };
  // 模拟旧版无 bracketVersion 的 4 场签表，应自动升级到 v2 且保留 guildPos 与 guessPool
  delete gwAcc.guildwarDb.arena.bracketVersion;
  gwAcc.guildwarDb.arena.guessPool["3_1_99"] = 50;
  gwAcc.guildwarDb.arena.matches = gwAcc.guildwarDb.arena.matches.filter((m) => m.stage === 3);
  env.store.saveAccount(gwAcc);

  // s1 全部读接口零崩溃且数据合法
  for (const id of [15405, 15406, 15407, 15408, 15600, 15601, 15631, 15632, 15635, 15637, 15639]) {
    await call(env, s1, id);
  }
  await call(env, s1, 15604, { i2s3_self: 0 });
  await call(env, s1, 15605, { i2s3_self: 0 });
  const bossInfo = (await call(env, s1, 15405)).reply;
  assert.ok(bossInfo.l2i3st[0].m2e3mbers.some((m) => int64Val(m.i2d) === p2.id));
  const ptRes = (await call(env, s1, 15602, { p2o3int_id: 1, i2s3_self: 0 })).reply;
  assert.ok(ptRes.h2e3ro_list.length > 0);
  assert.notEqual(ptRes.h2e3ro_list[0].b2a3se_id, 99999999);
  await call(env, s1, 15603, { p2o3int_id: 30, i2s3_self: 1 });
  const lineup = (await call(env, s1, 15632)).reply;
  const positions = lineup.l2i3st.map((m) => m.g2u3ild_pos);
  assert.equal(new Set(positions).size, positions.length, "Arena positions must be deduplicated");
  const migratedBracket = (await call(env, s1, 15639)).reply;
  assert.equal(migratedBracket.l2i3st.length, 8);
  assert.equal(env.store.getAccount("__xk_guildwar_system__").guildwarDb.arena.guessPool["3_1_99"], 50);
  await call(env, s1, 15638, { s2t3age: 3, r2o3om: 1, c2l3ient: 1 });
  const info99 = (await call(env, s1, 15641, { g2u3ild_id: 99 })).reply;
  assert.ok(info99.l2i3st.some((m) => int64Val(m.i2d) === p2.id));

  // 已解散公会玩家自动回退为孤狼，与公会 99 状态完全隔离
  const outBoss = (await call(env, sOut, 15405)).reply;
  assert.equal(int64Val(outBoss.l2i3st[0].g2u3ild_id), 0);
  const outWar = (await call(env, sOut, 15601)).reply;
  assert.equal(int64Val(outWar.o2b3ject_list[0].g2u3ild_id), 0);
  assert.equal(outWar.o2b3ject_list[0].c2u3r_atk, 0);
});

test("gwar hub real-time pushes, simulateBattle outputs, and daily/weekly scheduler settlement", async (t) => {
  const dir = makeTempDir(t);
  const env = await openEnv(dir);
  assert.ok(env.scheduler.listJobs().includes("gwar-daily-weekly-settlement"), "gwar scheduler job must be registered");

  const p1 = createPlayer(env, "gw1", "战团长", 50);
  const p2 = createPlayer(env, "gw2", "战团员", 45);
  seedSocialGuild(env, 123, "苍穹卫队", [p1, p2]);
  const s1 = makeSession(env.store, p1.id);
  const s2 = makeSession(env.store, p2.id);
  env.hub.attach(s1);
  env.hub.attach(s2);

  const s2Pushes = [];
  const origS2Send = s2.send.bind(s2);
  s2.send = (id, data) => {
    const sFields = protocol.s1toc2.get(id);
    assert.ok(sFields, `Missing s1toc2 schema for pushed ${id}`);
    const bytes = encodeFields(sFields, data);
    const frame = buildSCFrame(id, bytes);
    assert.equal(parseSCFrame(frame)?.id, id, `SC round-trip failed for pushed ${id}`);
    s2Pushes.push({ id, data });
    origS2Send(id, data);
  };

  // 1) Guild Boss challenge -> real simulateBattle o2b3jects/p2_3stat/round_end + live 15406/15408 guild push
  const b1 = await call(env, s1, 15409);
  const bPush = b1.all.find((m) => m.id === 15410)?.data;
  assert.ok(bPush, "expected 15410 push");
  assert.equal(bPush.o2b3jects.length, 2);
  assert.equal(bPush.o2b3jects[1].h2e3ros[0].b2o3ss, 1);
  assert.ok(bPush.p2_3stat.length >= 2);
  assert.ok(bPush.round_end >= 1 && bPush.round_end <= bPush.round_max);
  assert.ok(bPush.a2w3ards.length >= 1, "first daily hit grants reward");
  assert.ok(s2Pushes.some((m) => m.id === 15406), "expected live 15406 push to guildmate");
  assert.ok(s2Pushes.some((m) => m.id === 15408), "expected live 15408 push to guildmate");
  // Official daily_award_times = 2 -> 3rd hit gives no per-hit award
  await call(env, s1, 15409);
  const b3 = (await call(env, s1, 15409)).all.find((m) => m.id === 15410)?.data;
  assert.equal(b3.a2w3ards.length, 0, "3rd hit should respect daily_award_times=2");
  const p1ReplayBucket = env.store.getPlayer(p1.id).state.miscExt?.battle?.replays || {};
  assert.ok(Object.keys(p1ReplayBucket).length >= 3, "expected boss battle replays saved by simulateBattle");

  // 2) Guild War trial must NOT push guild logs; formal attack & save trial MUST push 15605/15609
  s2Pushes.length = 0;
  const tryRes = await call(env, s1, 15606, { p2o3int_id: 30, c2a3mp_type: 1, a2t3k_type: 0 });
  const tryPush = tryRes.all.find((m) => m.id === 15607)?.data;
  assert.ok(tryPush.p2_3stat.length >= 2);
  assert.ok(tryPush.r2o3und_end >= 1 && tryPush.r2o3und_end <= tryPush.r2o3und_max);
  assert.equal(tryPush.r2e3sult === 1 || tryPush.r2e3sult === 2, true);
  assert.equal(s2Pushes.some((m) => m.id === 15605), false, "trial attack must not push 15605");

  await call(env, s1, 15608);
  assert.ok(s2Pushes.some((m) => m.id === 15605), "saving trial must push 15605 to guildmate");
  assert.ok(s2Pushes.some((m) => m.id === 15609), "saving trial must push 15609 to guildmate");

  s2Pushes.length = 0;
  await call(env, s1, 15606, { p2o3int_id: 29, c2a3mp_type: 1, a2t3k_type: 1 });
  assert.ok(s2Pushes.some((m) => m.id === 15605), "formal attack must push 15605");
  assert.ok(s2Pushes.some((m) => m.id === 15609), "formal attack must push 15609");

  // 3) Arena lineup sort pushes 15632 to guildmate; bet broadcasts 15642
  s2Pushes.length = 0;
  await call(env, s1, 15633, { t2a3r_id: p2.id, g2u3ild_pos: 1 });
  assert.ok(s2Pushes.some((m) => m.id === 15632), "lineup sort must push 15632 to guildmate");

  const guess = (await call(env, s1, 15635)).reply;
  const gTarget = int64Val(guess.l2i3st[0].g2u3ild_id);
  s2Pushes.length = 0;
  await call(env, s1, 15636, { g2u3ild_id: gTarget, n2u3m: 100 });
  assert.ok(s2Pushes.some((m) => m.id === 15642), "bet must broadcast 15642 odds to other online players");

  // 4) Weekly settlement via scheduler settles boss/arena/war and broadcasts fresh rankings
  s2Pushes.length = 0;
  const nextWeekMs = Date.now() + 8 * 86400 * 1000;
  await env.scheduler.runTick(nextWeekMs);
  assert.ok(s2Pushes.some((m) => m.id === 15406), "weekly settlement should broadcast 15406");
  assert.ok(s2Pushes.some((m) => m.id === 15609), "weekly settlement should broadcast 15609");
  assert.ok(s2Pushes.some((m) => m.id === 15640), "weekly settlement should broadcast 15640");
  const gwAcc = env.store.getAccount("__xk_guildwar_system__");
  assert.ok(gwAcc.guildwarDb.boss.lastSettlement, "boss lastSettlement must exist");
  assert.ok(gwAcc.guildwarDb.arena.lastSettlement, "arena lastSettlement must exist");
  assert.ok(gwAcc.guildwarDb.war.lastSettlement, "war lastSettlement must exist");
});
