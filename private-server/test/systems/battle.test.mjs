// battle 组协议测试：真实 codec + 临时 store + dispatcher + register。
//
// 覆盖：
//   - 注册 id 全部来自 group-assignment.json 的 battle 段，且不含 ws-auth /
//     15000–15015 / 15300–15346；
//   - 16800 / 16850 / 23100 首包结构合法；
//   - 每个写协议后续读一致（含推送帧）；
//   - 所有回包都用真实 codec 编码、buildSCFrame/parseSCFrame、解码成功；
//   - 新建 store 重新载入后状态保留。
//
// 运行：
//   cd private-server
//   node --test test/systems/battle.test.mjs

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  loadProtocol,
  encodeFields,
  decodeFields,
  buildSCFrame,
  parseSCFrame,
  USE_KEY,
} from "../../src/codec/index.js";
import { loadConfigs } from "../../src/config/index.js";
import { createStore } from "../../src/storage/index.js";
import { createDispatcher } from "../../src/systems/dispatch.js";
import battle from "../../src/systems/battle/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, "../..");
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(SERVER_ROOT, "..", ".."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");
const GROUP_ASSIGNMENT = path.resolve(SERVER_ROOT, "../integration/protocol-usage/group-assignment.json");

const EXPECTED_IDS = [
  11501, 13300, 13404, 13417, 16000, 16001, 16010, 16011, 16021, 16022, 16400,
  16301, 16302, 16303, 16304, 16306, 16307, 16309,
  15900, 15901, 15903, 15904, 15905,
  16800, 16802, 16805, 16806, 16807, 16824,
  16850, 16851, 16853, 16854, 16855,
  16900, 16902, 16904, 16905, 16906,
  21600, 21601, 21603, 21606, 21610,
  23100,
  23660, 23661, 23690,
];

function fillFields(fields, src) {
  const input = src && typeof src === "object" ? src : {};
  const out = {};
  for (const f of fields || []) {
    const v = input[f.name];
    if (f.type === "array") {
      out[f.name] = Array.isArray(v) ? v.map((item) => fillFields(f.fields || [], item)) : [];
    } else if (f.type === "int64") {
      out[f.name] = typeof v === "string" ? v : String(v ?? "0~0");
    } else if (f.type === "string") {
      out[f.name] = String(v ?? "");
    } else {
      out[f.name] = v === undefined || v === null ? 0 : v;
    }
  }
  return out;
}

async function main(t) {
  const protocol = loadProtocol(PROTO_PATH);
  const config = await loadConfigs(PROJECT_ROOT);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-battle-test-"));
  const logs = [];
  const log = (message) => logs.push(String(message));
  let store = createStore({ dataDir, log });
  let dispatch = createDispatcher({ protocol, store, config, log });
  await battle.register(dispatch, { store, config, protocol, log });
  const player = store.createPlayer("battle-test-uid", { name: "战斗测试", sex: 1 });
  const account = store.getAccount("battle-test-uid");

  const sent = [];
  function makeSession(p) {
    const acc = store.getAccount(p.uid);
    return {
      uid: String(p.uid),
      account: acc,
      player: p,
      sent,
      send(id, obj) {
        const fields = protocol.s1toc2.get(id);
        assert.ok(fields, `s1toc2 missing fields for id ${id}`);
        // 先按 dispatcher 的顶层缺省逻辑补顶层字段，再交给 codec 严格编码。
        const filled = fillFields(fields, obj);
        const body = encodeFields(fields, filled);
        const frame = buildSCFrame(id, body, USE_KEY);
        const parsed = parseSCFrame(frame, USE_KEY);
        assert.equal(parsed.id, id);
        const decoded = decodeFields(fields, parsed.codec);
        sent.push({ id, obj: filled, decoded, bytes: body.length });
        return true;
      },
    };
  }
  let session = makeSession(player);

  async function call(id, data) {
    sent.length = 0;
    await dispatch.handle(session, id, data || {});
    const response = sent.find((m) => m.id === id) || null;
    const pushes = sent.filter((m) => m.id !== id);
    assert.ok(response, `id ${id} produced no response`);
    return { response, pushes, all: sent.slice() };
  }

  function assertNoHandlerErrors() {
    for (const [id, st] of dispatch.stats) {
      assert.equal(st.errors, 0, `handler ${id} had ${st.errors} errors`);
    }
    assert.ok(!logs.some((line) => line.includes("handler error")), `dispatch logged errors: ${logs.join("\n")}`);
  }

  await t.test("battle 注册集合严格落在 battle 段且不含排除区间", async () => {
    const group = JSON.parse(fs.readFileSync(GROUP_ASSIGNMENT, "utf8")).groups;
    const battleSet = new Set(group.battle);
    const authSet = new Set(group.ws_auth);
    const registered = [...dispatch.handlers.keys()].sort((a, b) => a - b);
    assert.deepEqual(registered, [...EXPECTED_IDS].sort((a, b) => a - b));
    for (const id of registered) {
      assert.ok(battleSet.has(id), `id ${id} is not assigned to battle`);
      assert.ok(!authSet.has(id), `id ${id} is ws-auth`);
      assert.ok(!(id >= 15000 && id <= 15015), `id ${id} belongs to social per lead ruling`);
      assert.ok(!(id >= 15300 && id <= 15346), `id ${id} belongs to social per lead ruling`);
    }
    for (const id of [16800, 16850, 23100]) {
      assert.ok(registered.includes(id), `mandatory id ${id} missing`);
    }
  });

  await t.test("16800/16850/23100 首包可 codec 编码/解码且字段完整", async () => {
    const r16800 = await call(16800);
    assert.ok(Array.isArray(r16800.response.decoded.p2a3ss_list));
    const types = r16800.response.decoded.p2a3ss_list.map((x) => x.d2u3n_id);
    for (const t of [101, 102, 103, 104]) assert.ok(types.includes(t), `16800 missing dungeon type ${t}`);
    for (const item of r16800.response.decoded.p2a3ss_list) {
      for (const key of ["d2u3n_id", "g2u3ard", "f2r3ee_mop_num", "g2o3ld_mop_num", "r2e3ward", "b2a3ttle_times", "i2s3_daily", "d2a3ily_rate", "l2a3st_guard"]) {
        assert.ok(key in item, `16800 item missing ${key}`);
      }
    }

    const r16850 = await call(16850);
    const list = r16850.response.decoded.l2i3st;
    assert.equal(list.length, 4);
    for (const type of [101, 102, 103, 104]) assert.ok(list.some((x) => x.d2u3n_id === type));
    for (const key of ["i2d", "l2i3st", "b2a3ttle_times", "i2t3em_id", "i2t3em_num", "t2i3mes", "r2e3fresh_times"]) {
      assert.ok(key in r16850.response.decoded, `16850 missing ${key}`);
    }
    assert.equal(r16850.response.decoded.i2d, 101);

    const r23100 = await call(23100, { t2y3pe: 101 });
    assert.deepEqual(Object.keys(r23100.response.decoded).sort(), [
      "c2h3arge", "e2n3d_time", "i2s3_charge", "n2o3rmal", "s2c3hedule", "s2u3b_type", "t2y3pe",
    ]);
    assert.equal(r23100.response.decoded.t2y3pe, 101);
    assert.deepEqual(r23100.response.decoded.n2o3rmal, []);
    assert.deepEqual(r23100.response.decoded.c2h3arge, []);
  });

  await t.test("主城建筑 13300 返回官方 38 个建筑位，引导 uid 对应正确且足迹不重叠", async () => {
    const r = await call(13300);
    const list = r.response.decoded.architectures;
    assert.equal(list.length, 38);
    const byUid = new Map(list.map((b) => [b.uid, b]));
    const expected = { 101: 1001, 103: 2002, 107: 1004, 111: 2001, 113: 2004, 117: 2003, 120: 2010, 130: 4001, 133: 5001 };
    for (const [uid, id] of Object.entries(expected)) {
      assert.ok(byUid.has(Number(uid)), `missing uid ${uid}`);
      assert.equal(byUid.get(Number(uid)).id, id, `uid ${uid} building id`);
    }
    const arch = config.get("architecture_cfg")["2"];
    const occupied = new Set();
    for (const b of list) {
      const expectedLevel = b.uid === 112 ? 1 : 0;
      assert.equal(b.level, expectedLevel, `uid ${b.uid} level`);
      assert.equal(b.state, 1, `uid ${b.uid} state`);
      assert.equal(b.direction, 1, `uid ${b.uid} direction`);
      assert.ok(b.pos_x >= 0 && b.pos_x < 100 && b.pos_y >= 0 && b.pos_y < 100);
      const cfg = arch[String(b.id)];
      for (let dy = 0; dy < cfg.size_y; dy++) for (let dx = 0; dx < cfg.size_x; dx++) {
        const key = `${b.pos_x + dx},${b.pos_y - dy}`;
        assert.ok(!occupied.has(key), `building overlap at ${key}`);
        occupied.add(key);
      }
    }
  });

  await t.test("主线引导 16010 新号从 100000 起，16011 完成当前节点后切到 100010", async () => {
    const guard = await call(16000);
    assert.equal(guard.response.decoded.g2u3ard_id, 0);
    const first = await call(16010);
    assert.deepEqual(first.response.decoded.t2r3igger_list, [{ i2d: 100000 }]);
    const done = await call(16011, { i2d: 100000 });
    assert.equal(done.response.decoded.c2o3de, 1);
    const second = await call(16010);
    assert.deepEqual(second.response.decoded.t2r3igger_list, [{ i2d: 100010 }]);
  });

  let snapshot16800;
  let snapshot16850;
  let snapshot23100;
  let snapshot15900;
  let snapshot21600;
  let snapshot16900;
  let snapshot23660;
  let snapshot23690;
  let snapshot21606;
  let snapshot16806;
  let snapshot15904;

  await t.test("地下城 16802/16805/16807/16824 写 → 16800/16806 读一致", async () => {
    const battle1 = await call(16802, { d2u3n_id: 101, g2u3ard: 1010001, trial_list: [], is_battle_skip: 1 });
    assert.equal(battle1.response.decoded.c2o3de, 1);
    assert.equal(battle1.response.decoded.g2u3ard, 1010001);
    assert.equal(battle1.response.decoded.b2a3ttle_times, 1);
    assert.ok(battle1.pushes.some((p) => p.id === 16803), "16802 should push 16803 settlement");
    assert.equal(battle1.pushes.find((p) => p.id === 16803).decoded.d2u3n_id, 101);

    let read = await call(16800);
    let d101 = read.response.decoded.p2a3ss_list.find((x) => x.d2u3n_id === 101);
    assert.equal(d101.g2u3ard, 1010001);
    assert.equal(d101.b2a3ttle_times, 1);
    assert.equal(d101.l2a3st_guard, 1010001);

    const claim = await call(16805, { d2u3n_id: 101, g2u3ard: 1010001 });
    assert.equal(claim.response.decoded.c2o3de, 1);
    read = await call(16800);
    d101 = read.response.decoded.p2a3ss_list.find((x) => x.d2u3n_id === 101);
    assert.deepEqual(d101.r2e3ward, [{ g2u3ard_id: 1010001 }]);

    const daily = await call(16807, { d2u3n_id: 101 });
    assert.equal(daily.response.decoded.c2o3de, 1);
    read = await call(16800);
    d101 = read.response.decoded.p2a3ss_list.find((x) => x.d2u3n_id === 101);
    assert.equal(d101.i2s3_daily, 1);

    const sweep = await call(16824, { d2u3n_id: 101, g2u3ard: 1010002 });
    assert.equal(sweep.response.decoded.c2o3de, 1);
    read = await call(16800);
    d101 = read.response.decoded.p2a3ss_list.find((x) => x.d2u3n_id === 101);
    assert.equal(d101.g2u3ard, 1010002);
    assert.equal(d101.f2r3ee_mop_num, 1);
    assert.equal(d101.g2o3ld_mop_num, 0);
    assert.equal(d101.b2a3ttle_times, 2);

    const vdo = await call(16806, { d2u3n_id: 101, g2u3ard: 1010002 });
    assert.deepEqual(vdo.response.decoded.p2o3s_list, []);
  });

  await t.test("深境试炼 16851/16853/16854/16855 写 → 16850 读一致", async () => {
    for (let i = 0; i < 4; i++) {
      const r = await call(16851, { d2u3n_id: 101 });
      assert.equal(r.response.decoded.c2o3de, 1);
      assert.ok(r.pushes.some((p) => p.id === 16852), "16851 should push 16852");
    }
    let read = await call(16850);
    let t101 = read.response.decoded.l2i3st.find((x) => x.d2u3n_id === 101);
    assert.equal(t101.g2u3ard, 1010005);

    const reward = await call(16853, { d2u3n_id: 101, g2u3ard: 1010005 });
    assert.equal(reward.response.decoded.c2o3de, 1);
    read = await call(16850);
    t101 = read.response.decoded.l2i3st.find((x) => x.d2u3n_id === 101);
    assert.deepEqual(t101.r2e3ward, [{ g2u3ard_id: 1010005 }]);

    const refresh = await call(16854);
    assert.equal(refresh.response.decoded.c2o3de, 1);
    read = await call(16850);
    assert.equal(read.response.decoded.r2e3fresh_times, 1);
    assert.equal(read.response.decoded.i2t3em_id, 30460023);

    const fast = await call(16855);
    assert.equal(fast.response.decoded.c2o3de, 1);
    read = await call(16850);
    assert.equal(read.response.decoded.t2i3mes, 1);
    t101 = read.response.decoded.l2i3st.find((x) => x.d2u3n_id === 101);
    assert.equal(t101.g2u3ard, 1010006);
    assert.equal(read.response.decoded.b2a3ttle_times, 5);
  });

  await t.test("征战关卡 15901/15903/15905 写 → 15900/15904 读一致", async () => {
    for (const guard of [1001, 1002, 1003, 1004]) {
      const r = await call(15901, { g2u3ard: guard, trial_list: [], aid_list: [] });
      assert.equal(r.response.decoded.c2o3de, 1);
      assert.equal(r.response.decoded.g2u3ard, guard);
      assert.equal(r.response.decoded.a2d3d_star, 3);
      assert.ok(r.pushes.some((p) => p.id === 15902), "15901 should push 15902");
      const settle = r.pushes.find((p) => p.id === 15902);
      assert.equal(settle.decoded.r2e3sult, 1);
    }
    let read = await call(15900);
    assert.equal(read.response.decoded.g2u3ard, 1005);
    assert.equal(read.response.decoded.l2a3st_star, 12);
    assert.equal(read.response.decoded.c2h3apters.find((c) => c.c2h3apter === 1).s2t3ar, 12);
    assert.equal(read.response.decoded.l2i3st.length, 4);

    const reward = await call(15903, { i2d: 1 });
    assert.equal(reward.response.decoded.c2o3de, 1);
    read = await call(15900);
    assert.deepEqual(read.response.decoded.r2e3ward, [{ i2d: 1 }]);

    const champs = await call(15904, { g2u3ard: 1005 });
    assert.equal(champs.response.decoded.g2u3ard, 1005);
    assert.deepEqual(champs.response.decoded.p2o3s_list, []);

    const daily = await call(15905);
    assert.equal(daily.response.decoded.c2o3de, 1);
    assert.equal(daily.response.decoded.d2a3ily_star, 12);
    read = await call(15900);
    assert.equal(read.response.decoded.d2a3ily_star, 12);
  });

  await t.test("竞技场 21601/21603/21610 写 → 21600/21606 读一致", async () => {
    let read = await call(21600);
    assert.equal(read.response.decoded.p2o3int, 1000);
    assert.equal(read.response.decoded.r2a3nk, 100);
    assert.equal(read.response.decoded.e2n3emy_list.length, 5);
    const beforeEnemyIds = read.response.decoded.e2n3emy_list.map((e) => e.i2d);

    const fight = await call(21601, { i2n3dex: 0 });
    assert.equal(fight.response.decoded.c2o3de, 1);
    assert.ok(fight.pushes.some((p) => p.id === 21602), "21601 should push 21602");
    assert.ok(fight.pushes.some((p) => p.id === 21609), "21601 should push 21609");
    read = await call(21600);
    assert.equal(read.response.decoded.d2a3ily_times, 1);
    assert.equal(read.response.decoded.t2o3tal_times, 1);
    assert.equal(read.response.decoded.d2a3ily_win, 1);
    assert.equal(read.response.decoded.p2o3int, 1011);
    assert.equal(read.response.decoded.r2a3nk, 99);
    assert.equal(read.response.decoded.f2r3ee_count, 4);

    const refresh = await call(21603);
    assert.equal(refresh.response.decoded.c2o3de, 1);
    read = await call(21600);
    const afterEnemyIds = read.response.decoded.e2n3emy_list.map((e) => e.i2d);
    assert.notDeepEqual(afterEnemyIds, beforeEnemyIds);

    const log = await call(21606);
    assert.equal(log.response.decoded.l2o3g_list.length, 1);
    assert.equal(log.response.decoded.l2o3g_list[0].r2e3sult, 1);
    assert.equal(log.response.decoded.l2o3g_list[0].a2t3k_name, "战斗测试");

    const skip = await call(21610, { i2s3_skip: 1 });
    assert.equal(skip.response.decoded.i2s3_skip, 1);
    read = await call(21600);
    assert.equal(read.response.decoded.i2s3_skip, 1);
  });

  await t.test("Boss 23661 写 → 23660/23690 读一致", async () => {
    let read = await call(23660, { act_id: 10011250 });
    assert.equal(read.response.decoded.act_id, 10011250);
    assert.equal(read.response.decoded.boss_list.length, 1);
    assert.equal(read.response.decoded.today_acc_hurt, "0~0");
    assert.ok(read.response.decoded.reward.length > 0);

    const attack = await call(23661, { act_id: 10011250, boss_id: read.response.decoded.boss_list[0].boss_id, aid_list: [] });
    assert.equal(attack.response.decoded.code, 1);
    assert.equal(attack.response.decoded.hurt, "0~1100");

    read = await call(23660, { act_id: 10011250 });
    assert.equal(read.response.decoded.today_acc_hurt, "0~1100");
    assert.equal(read.response.decoded.wave, 1);
    assert.equal(read.response.decoded.reward.find((r) => r.id === 1).state, 1);

    const logRead = await call(23690, { act_id: 10011250 });
    assert.equal(logRead.response.decoded.self_log.length, 1);
    assert.equal(logRead.response.decoded.self_log[0].val, 1100);
  });

  await t.test("守卫战 16902/16904/16906/16905 写 → 16900 读一致", async () => {
    let read = await call(16900);
    assert.equal(read.response.decoded.g2u3ard_id, 1);
    assert.equal(read.response.decoded.w2a3ve, 1);
    assert.equal(read.response.decoded.m2a3x_guard, 200);
    assert.equal(read.response.decoded.m2a3x_wave, 12);
    assert.equal(read.response.decoded.r2e3fresh_buff.length, 3);

    const start = await call(16902, { g2u3ard: 1 });
    assert.equal(start.response.decoded.c2o3de, 1);
    read = await call(16900);
    const buff = read.response.decoded.r2e3fresh_buff[0].b2u3ff_id;

    const pick = await call(16904, { b2u3ff_id: buff });
    assert.equal(pick.response.decoded.c2o3de, 1);
    read = await call(16900);
    assert.deepEqual(read.response.decoded.s2e3lect_buff, [{ b2u3ff_id: buff }]);

    const refresh = await call(16906, { g2u3ard: 1 });
    assert.equal(refresh.response.decoded.c2o3de, 1);
    assert.equal(refresh.response.decoded.r2e3fresh_buff.length, 3);
    read = await call(16900);
    assert.deepEqual(read.response.decoded.s2e3lect_buff, []);

    const wave = await call(16905, { g2u3ard: 1, w2a3ve: 1 });
    assert.equal(wave.response.decoded.c2o3de, 1);
    assert.equal(wave.response.decoded.w2a3ve, 2);
    assert.ok(wave.pushes.some((p) => p.id === 16903), "16905 should push 16903");
    read = await call(16900);
    assert.equal(read.response.decoded.w2a3ve, 2);
  });

  await t.test("23100 读共享 battlePass，16802 联动推进 s2c3hedule", async () => {
    player.state.battlePass = {
      t2y3pe: 101,
      s2c3hedule: 50,
      i2s3_charge: 1,
      n2o3rmal: [1, 2],
      c2h3arge: [3],
      e2n3d_time: 1735689600,
      s2u3b_type: 1,
    };
    store.savePlayer(player);

    let read = await call(23100, { t2y3pe: 101 });
    assert.equal(read.response.decoded.t2y3pe, 101);
    assert.equal(read.response.decoded.s2c3hedule, 50);
    assert.equal(read.response.decoded.i2s3_charge, 1);
    assert.deepEqual(read.response.decoded.n2o3rmal, [{ i2d: 1 }, { i2d: 2 }]);
    assert.deepEqual(read.response.decoded.c2h3arge, [{ i2d: 3 }]);
    assert.equal(read.response.decoded.e2n3d_time, 1735689600);
    assert.equal(read.response.decoded.s2u3b_type, 1);

    // 当前地下城 guard 为 1010002，下一关 1010003。
    const fight = await call(16802, { d2u3n_id: 101, g2u3ard: 1010003, is_battle_skip: 1 });
    assert.equal(fight.response.decoded.c2o3de, 1);
    read = await call(23100, { t2y3pe: 101 });
    assert.equal(read.response.decoded.s2c3hedule, 1010003);

    read = await call(23100, { t2y3pe: 201 });
    assert.equal(read.response.decoded.t2y3pe, 201);
    // 23100 按 t2y3pe 分桶，未推进的 201 不继承 101 的进度
    assert.equal(read.response.decoded.s2c3hedule, 0);
  });

  await t.test("全部读接口快照在重启 store 后保持一致", async () => {
    // 收尾读取：此时所有写协议都已有落盘状态。
    snapshot16800 = (await call(16800)).response.decoded;
    snapshot16850 = (await call(16850)).response.decoded;
    snapshot23100 = (await call(23100, { t2y3pe: 101 })).response.decoded;
    snapshot15900 = (await call(15900)).response.decoded;
    snapshot15904 = (await call(15904, { g2u3ard: 1005 })).response.decoded;
    snapshot16806 = (await call(16806, { d2u3n_id: 101, g2u3ard: 1010002 })).response.decoded;
    snapshot21600 = (await call(21600)).response.decoded;
    snapshot21606 = (await call(21606)).response.decoded;
    snapshot16900 = (await call(16900)).response.decoded;
    snapshot23660 = (await call(23660, { act_id: 10011250 })).response.decoded;
    snapshot23690 = (await call(23690, { act_id: 10011250 })).response.decoded;

    assertNoHandlerErrors();

    // 关闭旧实例，新建 store 从同一 dataDir 读回。
    const freshStore = createStore({ dataDir, log });
    const freshDispatch = createDispatcher({ protocol, store: freshStore, config, log });
    await battle.register(freshDispatch, { store: freshStore, config, protocol, log });
    const freshPlayer = freshStore.getPlayer(player.id);
    assert.ok(freshPlayer, "player not persisted");
    const oldSession = session;
    session = (() => {
      const acc = freshStore.getAccount(freshPlayer.uid);
      const buffer = [];
      return {
        uid: String(freshPlayer.uid),
        account: acc,
        player: freshPlayer,
        sent: buffer,
        send(id, obj) {
          const fields = protocol.s1toc2.get(id);
          assert.ok(fields, `s1toc2 missing fields for id ${id}`);
          const filled = fillFields(fields, obj);
          const body = encodeFields(fields, filled);
          const frame = buildSCFrame(id, body, USE_KEY);
          const parsed = parseSCFrame(frame, USE_KEY);
          assert.equal(parsed.id, id);
          buffer.push({ id, obj: filled, decoded: decodeFields(fields, parsed.codec), bytes: body.length });
          return true;
        },
      };
    })();
    const freshSent = session.sent;
    async function freshCall(id, data) {
      freshSent.length = 0;
      await freshDispatch.handle(session, id, data || {});
      const response = freshSent.find((m) => m.id === id);
      assert.ok(response, `fresh id ${id} produced no response`);
      return response.decoded;
    }
    const fresh = {
      p16800: await freshCall(16800),
      p16850: await freshCall(16850),
      p23100: await freshCall(23100, { t2y3pe: 101 }),
      p15900: await freshCall(15900),
      p15904: await freshCall(15904, { g2u3ard: 1005 }),
      p16806: await freshCall(16806, { d2u3n_id: 101, g2u3ard: 1010002 }),
      p21600: await freshCall(21600),
      p21606: await freshCall(21606),
      p16900: await freshCall(16900),
      p23660: await freshCall(23660, { act_id: 10011250 }),
      p23690: await freshCall(23690, { act_id: 10011250 }),
    };
    assert.deepEqual(fresh.p16800, snapshot16800);
    assert.deepEqual(fresh.p16850, snapshot16850);
    assert.deepEqual(fresh.p23100, snapshot23100);
    assert.deepEqual(fresh.p15900, snapshot15900);
    assert.deepEqual(fresh.p15904, snapshot15904);
    assert.deepEqual(fresh.p16806, snapshot16806);
    assert.deepEqual(fresh.p21600, snapshot21600);
    assert.deepEqual(fresh.p21606, snapshot21606);
    assert.deepEqual(fresh.p16900, snapshot16900);
    assert.deepEqual(fresh.p23660, snapshot23660);
    assert.deepEqual(fresh.p23690, snapshot23690);
    for (const [, st] of freshDispatch.stats) assert.equal(st.errors, 0);
    session = oldSession;
  });

  await t.test("清理", () => {
    assert.ok(sent.length >= 0);
    fs.rmSync(dataDir, { recursive: true, force: true });
  });
}

test("battle 组协议", async (t) => {
  await main(t);
});
