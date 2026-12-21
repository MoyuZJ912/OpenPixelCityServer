// 塔防 / 试炼塔 / 守卫战 / 副本补充系统测试（75 协议：52 原有 + 23 missing-battle）。
// 覆盖：全量注册与状态统计、与 core/battle/social/economy 零冲突、75 协议 C→S/S→C 编解码往返、
// 全部有状态业务流程、扣费发奖幂等与边界校验、磁盘持久化重开验证。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadProtocol, encodeFields, decodeFields } from "../../src/codec/index.js";
import { loadConfigs } from "../../src/config/index.js";
import { createStore } from "../../src/storage/index.js";
import { createDispatcher } from "../../src/systems/dispatch.js";
import { registerAll } from "../../src/systems/index.js";
import coreMod from "../../src/systems/core/index.js";
import battleMod from "../../src/systems/battle/index.js";
import socialMod from "../../src/systems/social/index.js";
import economyMod from "../../src/systems/economy/index.js";
import towerdef from "../../src/systems/towerdef/index.js";
import { rollGemExattr, ensureTdState } from "../../src/systems/towerdef/helpers.js";
import { ensureCore, addBagItem, bagCount, addCurrency, getCurrency } from "../../src/systems/core/state.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(__dirname, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");

const EXPECTED_IDS = [
  15700, 15701, 15702,
  16102, 16201, 16202,
  16801, 16820, 16821, 16822, 16825, 16826, 16827,
  16830, 16831, 16833, 16834, 16835, 16836, 16839,
  16857, 16858,
  16901,
  30101, 30102, 30103, 30104, 30105, 30106, 30107,
  32200, 32201, 32202, 32203, 32204, 32205, 32206, 32207,
  32215, 32216, 32217, 32218, 32219,
  32225, 32226, 32227, 32228,
  32230, 32231, 32232, 32233,
  32240, 32241, 32242, 32243, 32244, 32245, 32246, 32247, 32248, 32249,
  32256, 32257,
  32265, 32266,
  32270, 32271, 32272, 32273, 32275, 32276,
  32280, 32281,
  32310, 32315,
];

const PARTIAL_IDS = new Set([16857, 30103]);

const SKIPPED_PURE_PUSH_OR_UNUSED_IDS = [
  15703,
  16007, 16008, 16012, 16013, 16014, 16032,
  16804, 16856, 17001,
  32255, 32260, 32261,
  32339, 32341, 32342, 32345, 32346, 32347, 32350, 32351, 32355,
];

function makeSampleCs(fields) {
  const out = {};
  for (const f of fields || []) {
    if (f.type === "array") out[f.name] = [];
    else if (f.type === "string") out[f.name] = "{}";
    else if (f.type === "int64") out[f.name] = "0~0";
    else out[f.name] = 0;
  }
  return out;
}

function makeHarness(dataDir, protocol, config) {
  const logs = [];
  const log = (m) => logs.push(String(m));
  const store = createStore({ dataDir, log });
  const dispatch = createDispatcher({ protocol, store, config, log });
  return { logs, log, store, dispatch };
}

function makeSession(protocol, account, player) {
  const sent = [];
  const session = {
    uid: String(player.uid),
    account,
    player,
    send(id, obj) {
      const fields = protocol.s1toc2.get(id);
      assert.ok(fields, `s1toc2 missing for ${id}`);
      const bytes = encodeFields(fields, obj);
      sent.push({ id, decoded: decodeFields(fields, bytes) });
    },
  };
  async function call(dispatch, id, data = {}) {
    sent.length = 0;
    const csFields = protocol.c1tos2.get(id);
    assert.ok(csFields, `c1tos2 missing for ${id}`);
    const csDecoded = decodeFields(csFields, encodeFields(csFields, data));
    await dispatch.handle(session, id, csDecoded);
    const resp = sent.find((m) => m.id === id);
    assert.ok(resp, `id ${id} produced no response`);
    return { decoded: resp.decoded, pushes: sent.filter((m) => m.id !== id), all: sent.slice() };
  }
  return { session, sent, call };
}

test("systems/towerdef: 75 协议注册、零冲突、编解码往返、有状态流与持久化", async (t) => {
  const protocol = loadProtocol(PROTO_PATH);
  const config = await loadConfigs(PROJECT_ROOT);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-towerdef-test-"));
  t.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  const { logs, log, store, dispatch } = makeHarness(dataDir, protocol, config);
  const count = await towerdef.register(dispatch, { protocol, store, config, log });

  await t.test("注册数量、元数据与状态分布正确", () => {
    assert.equal(count, 75);
    assert.equal(dispatch.handlers.size, 75);
    let implCount = 0;
    let partialCount = 0;
    for (const id of EXPECTED_IDS) {
      assert.ok(dispatch.handlers.has(id), `missing handler ${id}`);
      const meta = dispatch.metas.get(id);
      assert.equal(meta.path, "systems/towerdef/index.js", `wrong path for ${id}`);
      if (meta.status === "implemented") {
        assert.ok(!PARTIAL_IDS.has(id), `${id} should be partial`);
        implCount++;
      } else if (meta.status === "partial") {
        assert.ok(PARTIAL_IDS.has(id), `${id} should be implemented`);
        partialCount++;
      } else {
        assert.fail(`unexpected status ${meta.status} for ${id}`);
      }
    }
    for (const skipId of SKIPPED_PURE_PUSH_OR_UNUSED_IDS) {
      assert.ok(!dispatch.handlers.has(skipId), `skipped id ${skipId} should not be registered`);
    }
    assert.equal(implCount, 73);
    assert.equal(partialCount, 2);
  });

  await t.test("与 core/battle/social/economy 全量注册零 ID 冲突", async () => {
    const check = makeHarness(dataDir, protocol, config);
    for (const g of [coreMod, battleMod, socialMod, economyMod]) {
      await g.register(check.dispatch, { protocol, store: check.store, config, log: check.log });
    }
    const baseSize = check.dispatch.handlers.size;
    for (const id of EXPECTED_IDS) {
      assert.ok(!check.dispatch.handlers.has(id), `towerdef id ${id} conflicts with core/battle/social/economy`);
    }
    const added = await towerdef.register(check.dispatch, { protocol, store: check.store, config, log: check.log });
    assert.equal(added, 75);
    assert.equal(check.dispatch.handlers.size, baseSize + 75);
  });

  // 全量编解码往返测试使用独立账号，避免污染主流程状态
  await t.test("全量 75 协议 C→S 与 S→C codec 往返零报错", async () => {
    const rtAcc = store.getOrCreateAccount("td-roundtrip-uid", { channel: "local" });
    const rtPlayer = store.createPlayer("td-roundtrip-uid", { name: "往返测试", sex: 1 });
    const rt = makeSession(protocol, rtAcc, rtPlayer);
    for (const id of EXPECTED_IDS) {
      const sample = makeSampleCs(protocol.c1tos2.get(id));
      const { decoded } = await rt.call(dispatch, id, sample);
      assert.equal(typeof decoded, "object", `id ${id} decoded reply must be object`);
    }
    for (const [id, st] of dispatch.stats) {
      assert.equal(st.errors, 0, `handler ${id} had ${st.errors} errors`);
    }
  });

  await t.test("rollGemExattr 不抽取权重为 0 的禁用词条", () => {
    const tmpPlayer = { id: 999, level: 1, state: {} };
    const td = ensureTdState(tmpPlayer, config);
    for (let i = 0; i < 200; i++) {
      const attrs = rollGemExattr(config, 1, 2, td, 0);
      assert.ok(attrs.length >= 1);
      assert.notEqual(attrs[0].k, 20003, "w2e3ight=0 的 20003 不应被抽中");
    }
  });

  // 主流程账号
  const acc = store.getOrCreateAccount("td-main-uid", { channel: "local" });
  const player = store.createPlayer("td-main-uid", { name: "塔防玩家", sex: 1 });
  player.level = 60;
  player.state.social = { guildId: 77, guildName: "星辰联盟" };
  store.savePlayer(player);
  const { core } = ensureCore(player, config);
  const { call } = makeSession(protocol, acc, player);

  await t.test("试炼塔 16801 / 16857 与现有 battle.dungeon / battle.realm 对接", async () => {
    player.state.battle = {
      dungeon: {
        "101": {
          guard: 101003,
          freeMop: 1,
          goldMop: 0,
          reward: [101001, 101002],
          battleTimes: 2,
          isDaily: 1,
          dailyRate: 150,
          lastGuard: 101002,
        },
      },
      realm: {
        replays: [123456],
      },
    };
    const r1 = await call(dispatch, 16801, { d2u3n_id: 101 });
    assert.equal(r1.decoded.d2u3n_id, 101);
    assert.equal(r1.decoded.g2u3ard, 101003);
    assert.equal(r1.decoded.b2a3ttle_times, 2);
    assert.equal(r1.decoded.i2s3_daily, 1);
    assert.equal(r1.decoded.r2e3ward.length, 2);

    const r2 = await call(dispatch, 16857, {});
    assert.deepEqual(r2.decoded.l2i3st.map((x) => x.r2e3play_id), ["0~123456"]);
  });

  await t.test("守卫战 30101-30107 完整流程与每日限制/幂等", async () => {
    const info0 = await call(dispatch, 30101);
    assert.equal(info0.decoded.g2r3ade, 1);
    assert.equal(info0.decoded.d2a3ily_count, 0);
    assert.equal(info0.decoded.i2s3_gain, 0);
    assert.ok(info0.decoded.l2e3vel >= 2, "60级玩家应匹配 >=2 的等级档位");

    const claim1 = await call(dispatch, 30106);
    assert.equal(claim1.decoded.c2o3de, 1);
    assert.ok(bagCount(core, 30140302) >= 1, "领取段位奖励应发放配置道具 30140302");
    const claim2 = await call(dispatch, 30106);
    assert.equal(claim2.decoded.c2o3de, 0, "重复领奖应幂等拒绝");

    const b1 = await call(dispatch, 30102);
    assert.equal(b1.decoded.c2o3de, 1);
    const push30103 = b1.pushes.find((p) => p.id === 30103);
    assert.ok(push30103, "30102 应推送 30103 战斗结算");
    assert.equal(push30103.decoded.r2e3sult, 1);
    assert.equal(push30103.decoded.i2s3_new, 1);
    assert.equal(push30103.decoded.c2u3r_rank, 1);

    const snap = await call(dispatch, 30103);
    assert.equal(snap.decoded.t2h3is_hurt, push30103.decoded.t2h3is_hurt);

    const b2 = await call(dispatch, 30102);
    assert.equal(b2.decoded.c2o3de, 1);
    const b3 = await call(dispatch, 30102);
    assert.equal(b3.decoded.c2o3de, 0, "超过每日 2 次应拒绝挑战");

    const logsRes = await call(dispatch, 30105);
    assert.equal(logsRes.decoded.l2o3g_list.length, 2);

    const notice = await call(dispatch, 30104);
    assert.equal(notice.decoded.g2r3ade, 1);
    const confirm = await call(dispatch, 30107);
    assert.equal(confirm.decoded.c2o3de, 1);
  });

  await t.test("塔防养成：装备/宝石抽奖洗练合成锁定/武器/技能/英雄/魔典", async () => {
    addBagItem(core, 36000002, 50000, config); // 夏日币
    addBagItem(core, 36000003, 5000, config);  // 夏日钻石
    addBagItem(core, 36000004, 100, config);   // 宝石洗练石
    addBagItem(core, 36000005, 50, config);    // 头盔强化石
    addBagItem(core, 36000006, 50, config);    // 护肩强化石
    addBagItem(core, 36000007, 50, config);    // 铠甲强化石
    addBagItem(core, 36000008, 50, config);    // 裙甲强化石
    addBagItem(core, 36000009, 50, config);    // 战靴强化石
    addBagItem(core, 36000010, 50, config);    // 戒指强化石
    addBagItem(core, 36000000, 10, config);    // 夏日秘药
    addBagItem(core, 36301001, 100, config);   // 青龙雷枪碎片
    addBagItem(core, 36403001, 100, config);   // 破障贯穿之枪碎片
    addBagItem(core, 36215030, 100, config);   // 沙滩露娜碎片
    addBagItem(core, 36202001, 100, config);   // 火球术残页
    addCurrency(core, "g2o3ld", 5000);

    const eq1 = addBagItem(core, 34200101, 1, config, { forceNew: true });
    const eq2 = addBagItem(core, 34200102, 1, config, { forceNew: true });
    const eqScrap = addBagItem(core, 34200103, 1, config, { forceNew: true });

    const role0 = await call(dispatch, 32200);
    assert.equal(role0.decoded.lev, 1);
    assert.equal(role0.decoded.tf_hero_id, 115040);
    assert.ok(Number(role0.decoded.fc.split("~")[1]) > 0);

    const wear1 = await call(dispatch, 32205, { pos: 1, item_id: eq1.i2d });
    assert.equal(wear1.decoded.code, 1);
    assert.equal(wear1.decoded.base_id, 34200101);
    assert.ok(wear1.pushes.some((p) => p.id === 32201));

    const wearBatch = await call(dispatch, 32206, { pos_list: [{ pos: 2, item_id: eq2.i2d }] });
    assert.equal(wearBatch.decoded.res, 1);

    const coinBeforeDecomp = bagCount(core, 36000002);
    const decomp = await call(dispatch, 32207, { item_list: [{ item_id: eqScrap.i2d }] });
    assert.equal(decomp.decoded.res, 1);
    assert.ok(bagCount(core, 36000002) > coinBeforeDecomp);

    const up1 = await call(dispatch, 32203, { pos: 1 });
    assert.equal(up1.decoded.res, 1);
    const upAll = await call(dispatch, 32204);
    assert.equal(upAll.decoded.res, 1);
    const eqInfo = await call(dispatch, 32202);
    assert.ok(eqInfo.decoded.pos_list[0].pos_level >= 2);
    assert.ok(eqInfo.decoded.master_lev >= 1);

    const diaBefore = bagCount(core, 36000003);
    const draw1 = await call(dispatch, 32275, { type: 1 });
    assert.equal(draw1.decoded.code, 1);
    assert.equal(bagCount(core, 36000003), diaBefore - 100);
    const draw10 = await call(dispatch, 32275, { type: 2 });
    assert.equal(draw10.decoded.code, 1);
    assert.equal(bagCount(core, 36000003), diaBefore - 1100);
    const gemsAfterDraw = core.bag.items.filter((it) => String(it.b2a3se_id).startsWith("35"));
    assert.equal(gemsAfterDraw.length, 11);
    assert.ok(gemsAfterDraw.some((g) => Number(String(g.b2a3se_id)[2]) >= 4), "十连保底至少 1 颗紫+");

    const gSlot1 = addBagItem(core, 35200001, 1, config, { forceNew: true });
    const inlay = await call(dispatch, 32215, { equip_pos: 1, pos: 1, id: gSlot1.i2d });
    assert.equal(inlay.decoded.code, 1);
    assert.equal(inlay.decoded.base_id, 35200001);

    const gBagWash = addBagItem(core, 35400001, 1, config, { forceNew: true });
    const lockRes = await call(dispatch, 32218, { equip_pos: 0, pos: 0, id: gBagWash.i2d, lock_type: 1 });
    assert.equal(lockRes.decoded.code, 1);
    assert.equal(lockRes.decoded.lock_type, 1);

    const washBefore = bagCount(core, 36000004);
    const washRes = await call(dispatch, 32216, { id: gBagWash.i2d });
    assert.equal(washRes.decoded.code, 1);
    assert.equal(bagCount(core, 36000004), washBefore - 3);
    assert.ok(washRes.decoded.attr.length >= 1);

    const gMergeA = addBagItem(core, 35200001, 1, config, { forceNew: true });
    const gMergeB = addBagItem(core, 35200001, 1, config, { forceNew: true });
    const gMergeC = addBagItem(core, 35200001, 1, config, { forceNew: true });
    const gMergeD = addBagItem(core, 35200001, 1, config, { forceNew: true });
    const gMergeE = addBagItem(core, 35200001, 1, config, { forceNew: true });
    const gLocked = addBagItem(core, 35200001, 1, config, { forceNew: true, exattr: [{ k: 9100, v: 1 }] });
    const mergeSkip = await call(dispatch, 32217, { list: [{ base_id: 35200001, ids: [{ id: gLocked.i2d }] }] });
    assert.equal(mergeSkip.decoded.code, 0, "锁定宝石不应被合成消耗");
    const mergeOk = await call(dispatch, 32217, {
      list: [{ base_id: 35200001, ids: [gMergeA, gMergeB, gMergeC, gMergeD, gMergeE].map((g) => ({ id: g.i2d })) }],
    });
    assert.equal(mergeOk.decoded.code, 1);
    assert.equal(mergeOk.decoded.list.length, 1);
    const seen = await call(dispatch, 32219, { id: mergeOk.decoded.list[0].id });
    assert.equal(seen.decoded.code, 1);

    const wAct = await call(dispatch, 32226, { id: 1001 });
    assert.equal(wAct.decoded.code, 1);
    const wWear = await call(dispatch, 32227, { id: 1001 });
    assert.equal(wWear.decoded.code, 1);
    const wUp = await call(dispatch, 32228, { id: 1001 });
    assert.equal(wUp.decoded.code, 1);
    assert.equal(wUp.decoded.star, 1);
    const wInfo = await call(dispatch, 32225);
    assert.equal(wInfo.decoded.id, 1001);
    assert.equal(wInfo.decoded.list[0].star, 1);

    const sAct = await call(dispatch, 32232, { id: 3001 });
    assert.equal(sAct.decoded.code, 1);
    const sWear = await call(dispatch, 32231, { pos: 1, id: 3001 });
    assert.equal(sWear.decoded.code, 1);
    const sUp = await call(dispatch, 32233, { id: 3001 });
    assert.equal(sUp.decoded.code, 1);
    assert.equal(sUp.decoded.star, 1);
    const sInfo = await call(dispatch, 32230);
    assert.equal(sInfo.decoded.list.length, 1);
    assert.equal(sInfo.decoded.act_list[0].star, 1);

    const hAct = await call(dispatch, 32248, { hero_id: 215030 });
    assert.equal(hAct.decoded.code, 1);
    const hWear = await call(dispatch, 32247, { hero_id: 215030 });
    assert.equal(hWear.decoded.code, 1);
    const hUp = await call(dispatch, 32249, { hero_id: 215030 });
    assert.equal(hUp.decoded.code, 1);
    assert.equal(hUp.decoded.star, 1);

    const mUp = await call(dispatch, 32257, { id: 2001 });
    assert.equal(mUp.decoded.code, 1);
    assert.equal(mUp.decoded.lv, 1);
    const mInfo = await call(dispatch, 32256);
    assert.equal(mInfo.decoded.master_lev, 1);

    const passives = await call(dispatch, 32273);
    assert.ok(passives.decoded.passive_ids.some((x) => x.passive_id === 1001));
    const lvRes = await call(dispatch, 32276);
    assert.equal(lvRes.decoded.lev, 1);
    const diffRes = await call(dispatch, 32280);
    assert.ok(diffRes.decoded.new_attrs.length > 0);
  });

  await t.test("塔防关卡/防重放/挂机幂等/体力/扫荡/排行/礼包/活动状态", async () => {
    const p0 = await call(dispatch, 32240);
    assert.equal(p0.decoded.stage_id, 1001);
    assert.equal(p0.decoded.power, 30);

    // 未进入战斗伪造结算应被拒绝
    const forged = await call(dispatch, 32242, {
      data: JSON.stringify({ status: 1, stage_id: 1001, weave: 20, hp: 1000, maxhp: 1000 }),
    });
    assert.equal(forged.decoded.code, 0, "未开战直接结算应拒绝");

    const locked = await call(dispatch, 32241, { stage_id: 1002 });
    assert.equal(locked.decoded.code, 0);

    const enter = await call(dispatch, 32241, { stage_id: 1001 });
    assert.equal(enter.decoded.code, 1);
    assert.equal(enter.decoded.power, 25);
    assert.equal(enter.decoded.heroes.length, 1);

    // 关卡不匹配结算应拒绝
    const mismatch = await call(dispatch, 32242, {
      data: JSON.stringify({ status: 1, stage_id: 1002, weave: 20, hp: 1000, maxhp: 1000 }),
    });
    assert.equal(mismatch.decoded.code, 0, "结算关卡不匹配应拒绝");

    const end = await call(dispatch, 32242, {
      data: JSON.stringify({ status: 1, stage_id: 1001, weave: 20, hp: 1000, maxhp: 1000, gameTime: 60, stopTime: 0 }),
    });
    assert.equal(end.decoded.code, 1);
    const lvPush = end.pushes.find((p) => p.id === 32276);
    assert.ok(lvPush, "结算胜利应推送 32276 等级/经验更新");
    assert.ok(Number(lvPush.decoded.exp.split("~")[1]) >= 25);

    // 重放同一结算包应拒绝（幂等防刷）
    const replay = await call(dispatch, 32242, {
      data: JSON.stringify({ status: 1, stage_id: 1001, weave: 20, hp: 1000, maxhp: 1000 }),
    });
    assert.equal(replay.decoded.code, 0, "重复提交同一战斗结算应拒绝");

    const p1 = await call(dispatch, 32240);
    assert.equal(p1.decoded.stage_id, 1002);
    assert.equal(p1.decoded.stage_list[0].pass_status, 3);

    const rw1 = await call(dispatch, 32243, { stage_id: 1001 });
    assert.equal(rw1.decoded.code, 1);
    const rw2 = await call(dispatch, 32243, { stage_id: 1001 });
    assert.equal(rw2.decoded.code, 0);

    // 挂机领奖：无效 sign 拒绝、不足 10 分钟拒绝、累计后可领且连点拒绝
    const hangBad = await call(dispatch, 32244, { sign: 0 });
    assert.equal(hangBad.decoded.code, 0);
    const hangTooEarly = await call(dispatch, 32244, { sign: 1 });
    assert.equal(hangTooEarly.decoded.code, 0);
    player.state.towerdef.td.autoStartSec -= 1200;
    const hang = await call(dispatch, 32244, { sign: 1 });
    assert.equal(hang.decoded.code, 1);
    const hangDup = await call(dispatch, 32244, { sign: 1 });
    assert.equal(hangDup.decoded.code, 0, "刚领取挂机奖励后应幂等拒绝");

    const sweep = await call(dispatch, 32244, { sign: 2 });
    assert.equal(sweep.decoded.code, 1);

    const goldBefore = getCurrency(core, "g2o3ld");
    const buyAuto = await call(dispatch, 32245, { num: 2 });
    assert.equal(buyAuto.decoded.code, 1);
    assert.equal(buyAuto.decoded.buy_auto_times, 2);
    assert.equal(getCurrency(core, "g2o3ld"), goldBefore - 200);

    const buyPow = await call(dispatch, 32246, { num: 3 });
    assert.equal(buyPow.decoded.code, 1);
    assert.equal(buyPow.decoded.power, 28);

    const perRank = await call(dispatch, 32265);
    assert.equal(perRank.decoded.pos, 1);
    assert.equal(perRank.decoded.my_stage_id, 1002);
    const guildRank = await call(dispatch, 32266);
    assert.equal(guildRank.decoded.pos, 1);
    assert.ok(guildRank.decoded.score >= 2);

    const giftList = await call(dispatch, 32270);
    assert.equal(giftList.decoded.list.length, 5);
    const freeBuy1 = await call(dispatch, 32271, { gift_id: 1 });
    assert.equal(freeBuy1.decoded.code, 1);
    const freeBuy2 = await call(dispatch, 32271, { gift_id: 1 });
    assert.equal(freeBuy2.decoded.code, 0, "免费礼包限购 1 次");
    const goldBuy = await call(dispatch, 32271, { gift_id: 2 });
    assert.equal(goldBuy.decoded.code, 1);
    const chargeBuy = await call(dispatch, 32271, { gift_id: 3 });
    assert.equal(chargeBuy.decoded.code, 0, "直充礼包应拒绝金币/免费路径");

    const ref = await call(dispatch, 32272);
    assert.ok(ref.decoded.buff_refresh_times >= 1);
    const act1 = await call(dispatch, 32281);
    const act2 = await call(dispatch, 32281);
    assert.equal(act1.decoded.status, 1);
    assert.ok(act1.decoded.end_time > Math.floor(Date.now() / 1000));
    assert.equal(act2.decoded.end_time, act1.decoded.end_time, "活动滚动结束时间应稳定持久化");
  });

  await t.test("新增 23 协议：巅峰之战/活跃宝箱成就/SLFB/BDGN/远征推荐/兑换/条件统计", async () => {
    // 1. 巅峰之战 15700-15702 (+ push 15703)
    const pk0 = await call(dispatch, 15700);
    assert.equal(pk0.decoded.p2o3int_list.length, 6);
    const pkPre = await call(dispatch, 15701, { p2o3int_id: 1, c2o3unt: 1 });
    assert.equal(pkPre.decoded.p2o3int_id, 1);
    const pkAtk = await call(dispatch, 15702, { p2o3int_id: 1, c2o3unt: 5 });
    assert.equal(pkAtk.decoded.r2e3s, 1);
    const push15703 = pkAtk.pushes.find((p) => p.id === 15703);
    assert.ok(push15703 && push15703.decoded.r2e3sult === 1);
    const pkDup = await call(dispatch, 15702, { p2o3int_id: 1, c2o3unt: 5 });
    assert.equal(pkDup.decoded.r2e3s, 0, "已占领据点应拒绝重复挑战");

    // 2. 活跃宝箱与成就 16102 / 16201 / 16202
    const boxFail = await call(dispatch, 16102);
    assert.equal(boxFail.decoded.c2o3de, 0, "活跃度不足应拒绝领箱");
    core.tasks.activity.active = 120;
    const boxOk = await call(dispatch, 16102);
    assert.equal(boxOk.decoded.c2o3de, 1);
    assert.equal(boxOk.decoded.a2c3tive, 20);
    assert.ok(bagCount(core, 20210100) >= 1);

    // 玩家 level=60 -> 可领取 10301 (10级), 10302 (30级), 10303 (60级)
    const ach1 = await call(dispatch, 16201, { i2d: 10301 });
    assert.equal(ach1.decoded.c2o3de, 1);
    assert.equal(ach1.decoded.n2e3xt_id, 10302);
    const achDup = await call(dispatch, 16201, { i2d: 10301 });
    assert.equal(achDup.decoded.c2o3de, 0, "重复领取成就应拒绝");
    const glryFail = await call(dispatch, 16202);
    assert.equal(glryFail.decoded.c2o3de, 0, "成就经验不足应拒绝");
    player.state.towerdef.achieve.exp = 25;
    const glryOk = await call(dispatch, 16202);
    assert.equal(glryOk.decoded.c2o3de, 1);
    assert.equal(glryOk.decoded.l2e3v, 1);

    // 3. SLFB 日常/试炼副本 16820-16822/16825-16827/16858
    const slfb0 = await call(dispatch, 16820);
    assert.ok(slfb0.decoded.p2a3ss_list.length >= 4);
    assert.equal(slfb0.decoded.i2s3_red, 1);
    const clearRed = await call(dispatch, 16827);
    assert.equal(clearRed.decoded.c2o3de, 1);
    const slfbAfterRed = await call(dispatch, 16820);
    assert.equal(slfbAfterRed.decoded.i2s3_red, 0);

    const skipErr = await call(dispatch, 16822, { d2u3n_id: 201, g2u3ard: 2010003, trial_list: [] });
    assert.equal(skipErr.decoded.c2o3de, 0, "跳关挑战应拒绝");
    const slfbWin1 = await call(dispatch, 16822, { d2u3n_id: 201, g2u3ard: 2010001, trial_list: [] });
    assert.equal(slfbWin1.decoded.c2o3de, 1);
    assert.ok(slfbWin1.pushes.some((p) => p.id === 16823));
    const slfbWin2 = await call(dispatch, 16822, { d2u3n_id: 201, g2u3ard: 2010002, trial_list: [] });
    assert.equal(slfbWin2.decoded.c2o3de, 1);
    const slfbOne = await call(dispatch, 16821, { d2u3n_id: 201 });
    assert.equal(slfbOne.decoded.g2u3ard, 2010002);
    assert.ok(slfbOne.decoded.f2r3ee_num >= 1);

    const slfbLogs = await call(dispatch, 16826, { d2u3n_id: 201, g2u3ard: 2010002 });
    assert.equal(slfbLogs.decoded.p2o3s_list.length, 1);
    const ms1 = await call(dispatch, 16825, { d2u3n_id: 201, g2u3ard: 2010002 });
    assert.equal(ms1.decoded.c2o3de, 1);
    const ms2 = await call(dispatch, 16825, { d2u3n_id: 201, g2u3ard: 2010002 });
    assert.equal(ms2.decoded.c2o3de, 0, "里程碑奖励应幂等拒绝");
    const sweepAll = await call(dispatch, 16858);
    assert.equal(sweepAll.decoded.code, 1);

    // 4. 神域/魔物森林 BDGN 16830/16831/16833-16836/16839
    const bd0 = await call(dispatch, 16830);
    assert.equal(bd0.decoded.m2o3n_list.length, 5);
    assert.ok(bd0.decoded.s2h3op_list.length >= 1);
    const bdDet = await call(dispatch, 16839, { p2o3s: 1 });
    assert.equal(bdDet.decoded.p2o3s, 1);
    assert.ok(bdDet.decoded.a2w3ard.length >= 1);

    const bdFight = await call(dispatch, 16831, { p2o3s: 1, i2s3_done: 0 });
    assert.equal(bdFight.decoded.c2o3de, 1);
    assert.ok(bdFight.pushes.some((p) => p.id === 16832));
    assert.ok(bdFight.pushes.some((p) => p.id === 16841));
    const bdFightDup = await call(dispatch, 16831, { p2o3s: 1, i2s3_done: 0 });
    assert.equal(bdFightDup.decoded.c2o3de, 0, "已击败守卫应拒绝重复挑战");

    const bdRef1 = await call(dispatch, 16833, { p2o3s: 1 });
    assert.equal(bdRef1.decoded.c2o3de, 1);
    assert.equal(bdRef1.decoded.t2i3mes, 1);
    const goldPreRef = getCurrency(core, "g2o3ld");
    const bdRef2 = await call(dispatch, 16833, { p2o3s: 1 });
    assert.equal(bdRef2.decoded.c2o3de, 1);
    assert.equal(getCurrency(core, "g2o3ld"), goldPreRef - 50, "第 2 次刷新应扣除 50 钻石/金币");

    const bdBuy1 = await call(dispatch, 16834, { p2o3s: 1 });
    assert.equal(bdBuy1.decoded.c2o3de, 1);
    assert.ok(bdBuy1.pushes.some((p) => p.id === 16841));
    const bdBuy2 = await call(dispatch, 16834, { p2o3s: 1 });
    assert.equal(bdBuy2.decoded.c2o3de, 0, "神秘商店限购 1 次");

    player.state.towerdef.bdgn.weekTasks["1"] = 4;
    const bdTask1 = await call(dispatch, 16835, { i2d: 1 });
    assert.equal(bdTask1.decoded.c2o3de, 1);
    assert.equal(bdTask1.decoded.a2c3tive, 10);
    assert.ok(bdTask1.decoded.a2t3tr.length >= 1);
    const bdTask2 = await call(dispatch, 16835, { i2d: 1 });
    assert.equal(bdTask2.decoded.c2o3de, 0);

    player.state.towerdef.bdgn.active = 60;
    const bdAct1 = await call(dispatch, 16836, { n2u3m: 50 });
    assert.equal(bdAct1.decoded.c2o3de, 1);
    const bdAct2 = await call(dispatch, 16836, { n2u3m: 50 });
    assert.equal(bdAct2.decoded.c2o3de, 0);

    // 5. 守卫远征推荐阵容 16901
    player.state.battle.expedition = { guard: 3, wave: 1 };
    const expRec = await call(dispatch, 16901, { g2u3ard: 1 });
    assert.equal(expRec.decoded.g2u3ard, 1);
    assert.equal(expRec.decoded.l2i3st.length, 1);

    // 6. 背包兑换 32310
    const exFail = await call(dispatch, 32310, { id: 20210610 });
    assert.equal(exFail.decoded.code, 0, "缺少源道具应拒绝兑换");
    addBagItem(core, 20210610, 2, config);
    const targetBefore = bagCount(core, 20210600);
    const exOk = await call(dispatch, 32310, { id: 20210610 });
    assert.equal(exOk.decoded.code, 1);
    assert.equal(bagCount(core, 20210610), 1);
    assert.equal(bagCount(core, 20210600), targetBefore + 1);

    // 7. 主城条件任务统计 32315
    const cond = await call(dispatch, 32315);
    assert.equal(cond.decoded.task_list.length, 3);
    const type3 = cond.decoded.task_list.find((x) => x.type === 3);
    assert.ok(type3 && type3.count >= 2, "应包含当日守卫战挑战次数 2");
  });

  await t.test("磁盘重开 store 后全部塔防/守卫/榜单及新增状态完整持久化", async () => {
    const reopened = makeHarness(dataDir, protocol, config);
    await towerdef.register(reopened.dispatch, {
      protocol,
      store: reopened.store,
      config,
      log: reopened.log,
    });
    const reAcc = reopened.store.getAccount("td-main-uid");
    const rePlayer = reopened.store.getPlayer(player.id);
    assert.ok(reAcc && rePlayer, "重开后账号与角色必须存在");
    const re = makeSession(protocol, reAcc, rePlayer);

    const role = await re.call(reopened.dispatch, 32200);
    assert.equal(role.decoded.tf_hero_id, 215030);
    const pass = await re.call(reopened.dispatch, 32240);
    assert.equal(pass.decoded.stage_id, 1002);
    assert.equal(pass.decoded.power, 28);
    assert.equal(pass.decoded.buy_auto_times, 2);
    assert.deepEqual(pass.decoded.stage_list[0].award_ids.map((x) => x.award_id), [1, 2, 3]);
    const wInfo = await re.call(reopened.dispatch, 32225);
    assert.equal(wInfo.decoded.id, 1001);
    assert.equal(wInfo.decoded.list[0].star, 1);
    const sInfo = await re.call(reopened.dispatch, 32230);
    assert.equal(sInfo.decoded.act_list[0].star, 1);
    const mInfo = await re.call(reopened.dispatch, 32256);
    assert.equal(mInfo.decoded.master_lev, 1);
    const gInfo = await re.call(reopened.dispatch, 30101);
    assert.equal(gInfo.decoded.d2a3ily_count, 2);
    assert.equal(gInfo.decoded.i2s3_gain, 1);
    assert.ok(gInfo.decoded.r2a3nk_list.length >= 1);
    const rank = await re.call(reopened.dispatch, 32265);
    assert.equal(rank.decoded.pos, 1);
    assert.equal(rank.decoded.my_stage_id, 1002);

    // 验证新增状态重开持久化
    const pk = await re.call(reopened.dispatch, 15700);
    assert.equal(Number(pk.decoded.p2o3int_list[0].o2c3cupy_id.split("~")[1]), player.id);
    const slfb = await re.call(reopened.dispatch, 16820);
    assert.equal(slfb.decoded.i2s3_red, 0);
    const slfbLogs = await re.call(reopened.dispatch, 16826, { d2u3n_id: 201, g2u3ard: 2010002 });
    assert.equal(slfbLogs.decoded.p2o3s_list.length, 1);
    const bd = await re.call(reopened.dispatch, 16830);
    assert.equal(bd.decoded.t2i3mes, 2);
    assert.deepEqual(bd.decoded.r2e3ward.map((x) => x.n2u3m), [50]);
    assert.ok(bd.decoded.a2t3tr.length >= 1);
    const glry = await re.call(reopened.dispatch, 16201, { i2d: 10301 });
    assert.equal(glry.decoded.c2o3de, 0, "重开后成就领取态应保持幂等");
  });

  await t.test("全部调用零未捕获异常", () => {
    for (const [id, st] of dispatch.stats) {
      assert.equal(st.errors, 0, `handler ${id} had ${st.errors} errors`);
    }
    assert.ok(!logs.some((l) => l.includes("handler error")), logs.join("\n"));
  });
});
