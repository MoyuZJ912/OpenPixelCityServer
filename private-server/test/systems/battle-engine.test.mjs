// Battle Engine & Item 4/5 集成测试：
// 覆盖 simulateBattle 胜负/多回合/回放上限、30003/30020、16806/15904 战报、
// 11501 真实社交榜单、13000/13001/13003/13004 g4u5ild_build_cfg、
// 13304 globalBuildBonus、16400/16401 建筑与繁荣度加成、dispatch.unhandledHits。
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
import core from "../../src/systems/core/index.js";
import battle from "../../src/systems/battle/index.js";
import social from "../../src/systems/social/index.js";
import economy from "../../src/systems/economy/index.js";
import miscExt from "../../src/systems/core-ext/misc-ext.js";
import growthExt from "../../src/systems/core-ext/growth-ext.js";
import { ensureCore, addCurrency, getCurrency, fromInt64, readConfig } from "../../src/systems/core/state.js";
import { ensureCityState, ARCH_STATE } from "../../src/systems/core/city-logic.js";
import { simulateBattle } from "../../src/systems/battle/engine.js";
import { createScheduler } from "../../src/systems/scheduler.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SERVER_ROOT = path.resolve(__dirname, "../..");
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(SERVER_ROOT, "..", ".."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");

function makeSession(protocol, account, player) {
  const sent = [];
  const session = {
    uid: String(player.uid),
    account,
    player,
    sent,
    send(id, obj) {
      const fields = protocol.s1toc2.get(id);
      assert.ok(fields, `s1toc2 missing for ${id}`);
      const bytes = encodeFields(fields, obj);
      sent.push({ id, decoded: decodeFields(fields, bytes) });
      return true;
    },
  };
  return session;
}

function boostHeroes(player, config, perHeroFc) {
  const { core: c } = ensureCore(player, config);
  for (const h of c.heroes.list) {
    h.l2e3vel = 120;
    h.s2t3ar = 6;
    h.f2c = perHeroFc;
    h.a2t3tr_list = [
      { k2e3y: 2, v2a3lue: Math.round(perHeroFc * 0.85) },
      { k2e3y: 3, v2a3lue: Math.round(perHeroFc * 0.18) },
      { k2e3y: 4, v2a3lue: Math.round(perHeroFc * 0.05) },
      { k2e3y: 5, v2a3lue: 250 },
    ];
  }
  c.f2c = c.heroes.list.reduce((s, h) => s + Number(h.f2c || 0), 0);
}

test("battle-engine & item 4/5 integration", async (t) => {
  const protocol = loadProtocol(PROTO_PATH);
  const config = await loadConfigs(PROJECT_ROOT);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-battle-engine-"));
  t.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  const errors = [];
  const log = (m) => {
    const s = String(m);
    if (s.includes("handler error") || s.includes("encode failed")) errors.push(s);
  };
  const store = createStore({ dataDir, log });
  const hubPushes = [];
  const onlineSessions = new Set();
  const fakeHub = {
    isOnline: (pid) => [...onlineSessions].some((s) => Number(s.player?.id) === Number(pid)),
    onlinePlayerIds: () => [...onlineSessions].map((s) => Number(s.player?.id)).filter((n) => n > 0),
    onlineCount: () => onlineSessions.size,
    sendToPlayer(pid, id, obj) {
      hubPushes.push({ pid: Number(pid), id, obj });
      let sent = 0;
      for (const s of onlineSessions) {
        if (Number(s.player?.id) === Number(pid)) {
          s.send(id, obj);
          sent++;
        }
      }
      return sent;
    },
    sendToPlayers: () => 0,
    sendToGuild: () => 0,
    broadcast: () => 0,
    forEachOnline(fn) { for (const s of onlineSessions) fn(s); },
  };
  const scheduler = createScheduler({ log });
  const dispatch = createDispatcher({ protocol, store, config, log, hub: fakeHub, scheduler });
  for (const g of [core, battle, social, economy]) {
    await g.register(dispatch, { store, config, protocol, log, hub: fakeHub, scheduler });
  }
  await miscExt.register(dispatch, { store, config, protocol, log, hub: fakeHub, scheduler });
  await growthExt.register(dispatch, { store, config, protocol, log, hub: fakeHub, scheduler });

  const acc1 = store.getOrCreateAccount("be-u1", { channel: "local" });
  const p1 = store.createPlayer("be-u1", { name: "引擎主角", sex: 1 });
  const acc2 = store.getOrCreateAccount("be-u2", { channel: "local" });
  const p2 = store.createPlayer("be-u2", { name: "榜单高手", sex: 2 });
  ensureCore(p1, config);
  ensureCore(p2, config);
  boostHeroes(p1, config, 600000);
  boostHeroes(p2, config, 900000);
  p2.level = 55;
  addCurrency(p1.state.core, "g2o3ld", 50000);
  addCurrency(p1.state.core, "c2o3in", 500000);
  store.savePlayer(p1);
  store.savePlayer(p2);

  const s1 = makeSession(protocol, acc1, p1);
  const s2 = makeSession(protocol, acc2, p2);
  onlineSessions.add(s1);
  onlineSessions.add(s2);
  async function call(session, id, data = {}) {
    session.sent.length = 0;
    await dispatch.handle(session, id, data);
    const resp = session.sent.find((m) => m.id === id) || null;
    const pushes = session.sent.filter((m) => m.id !== id);
    return { res: resp ? resp.decoded : null, pushes };
  }

  await t.test("simulateBattle() 产生真实胜负、多回合 rounds、合法 objects/p_stat 并限制回放上限为 20", () => {
    const winSim = simulateBattle({
      player: p1,
      config,
      enemyFc: 500000,
      enemyName: "弱敌",
      playId: 1001,
      battleType: 1,
      seed: 42,
    });
    assert.equal(winSim.win, true);
    assert.equal(winSim.resultCode, 1);
    assert.ok(winSim.rounds.length >= 1);
    assert.ok(winSim.rounds[0].actions.length >= 1);
    assert.equal(winSim.o2b3jects.length, 2);
    assert.ok(winSim.o2b3jects[0].h2e3ros.length >= 1);
    assert.ok(winSim.o2b3jects[1].h2e3ros.length >= 1);
    assert.ok(winSim.p2_3stat.length >= 2);
    assert.ok(winSim.totalDamageDealt > 0);

    const loseSim = simulateBattle({
      player: p1,
      config,
      enemyFc: 50000000,
      enemyName: "强敌",
      playId: 1002,
      battleType: 1,
      seed: 43,
    });
    assert.equal(loseSim.win, false);
    assert.equal(loseSim.resultCode, 0);
    assert.ok(loseSim.rounds.length >= 1);
    assert.equal(loseSim.o2b3jects.length, 2);
    assert.ok(loseSim.p2_3stat.some((u) => u.g2r3oup === 1 && u.i2s3_die === 1));

    // 连续保存 25 场战斗回放，replays 键数量不得超过 20
    for (let i = 1; i <= 25; i++) {
      simulateBattle({
        player: p1,
        config,
        enemyFc: 500000,
        playId: 2000 + i,
        battleType: 1,
        seed: 100 + i,
      });
    }
    const replays = p1.state.miscExt.battle.replays;
    const keys = Object.keys(replays);
    assert.equal(keys.length, 20);
    assert.equal("2001" in replays, false, "oldest replay should be evicted");
    assert.equal("2025" in replays, true, "newest replay should be retained");
    assert.equal(p1.state.miscExt.battle.lastReplayId, 2025);
  });

  await t.test("30003 返回完整回合动画命令结构（a2t3trs/b2u3ffs/b2e3at_orders/l2o3ok_plays），30020/30040 完整工作", async () => {
    const schema30003 = protocol.s1toc2.get(30003);
    const actFields = schema30003.find((f) => f.name === "r2o3unds").fields.find((f) => f.name === "a2c3ts").fields;
    assert.equal(actFields.some((f) => f.name === "s2k3ill_plays"), false, "s2k3ill_plays not in xkpro schema");
    assert.equal(actFields.some((f) => f.name === "b2e3at_orders"), true);
    assert.equal(actFields.some((f) => f.name === "l2o3ok_plays"), true);

    // 确认使用 h4e5ro_cfg["2"].a2n3ger_skill（而非不存在的 u2l3t_skill）
    const p1Hero = p1.state.core.heroes.list[0];
    const hDef = readConfig(config, "h4e5ro_cfg")?.["2"]?.[String(p1Hero.b2a3se_id)];
    const expectedSkills = new Set([Number(hDef?.n2o3rmal_skill || 0), Number(hDef?.a2n3ger_skill || 0)].filter((x) => x > 0));

    // 多回合势均力敌战斗确保出现怒气技释放、b2u3ffs 添加/过期与 l2o3ok_plays / b2e3at_orders
    const tankyDef = p1.state.core.heroes.list.map((h) => ({
      ...h,
      a2t3tr_list: [
        { k2e3y: 2, v2a3lue: 1200000 },
        { k2e3y: 3, v2a3lue: 50000 },
        { k2e3y: 4, v2a3lue: 40000 },
        { k2e3y: 5, v2a3lue: 100 },
      ],
    }));
    const multiSim = simulateBattle({
      player: p1,
      config,
      defHeroes: tankyDef,
      enemyName: "耐打木桩",
      playId: 3099,
      battleType: 1,
      maxRounds: 8,
      seed: 777,
    });
    assert.ok(multiSim.r2o3unds.length >= 4, "multi-round battle expected");
    assert.ok(multiSim.r2o3unds.some((r) => r.a2c3ts.some((a) => expectedSkills.has(fromInt64(a.s2k3iid)))), "real hero skill IDs should be emitted");
    assert.ok(multiSim.r2o3unds.some((r) => r.a2c3ts.some((a) => a.b2e3at_orders.length >= 1)), "b2e3at_orders should be populated");
    assert.ok(multiSim.r2o3unds.some((r) => r.a2c3ts.some((a) => a.l2o3ok_plays.length >= 1)), "l2o3ok_plays should be populated");
    assert.ok(multiSim.r2o3unds.some((r) => r.a2c3ts.some((a) => a.b2u3ffs.some((b) => b.a2c3ttp === 1))), "b2u3ffs add should be emitted");
    assert.ok(multiSim.r2o3unds.some((r) => r.a2c3ts.some((a) => a.b2u3ffs.some((b) => b.a2c3ttp === 0))), "b2u3ffs expire should be emitted with a2c3ttp=0 (zhsgd.buffEvt)");
    assert.ok(multiSim.r2o3unds.some((r) => r.a2c3ts.some((a) => fromInt64(a.s2k3iid) === Number(hDef?.a2n3ger_skill || 0))), "real anger_skill should trigger");
    // 验证 zhsgd.6a141.js 客户端渲染契约：m2t3ype=1、b2u3ffid 命中真实配置、伤害使用 s2u3border=1/k=2|3/负值、血量同步使用 k=12、治疗使用 k=5/正值
    const buffCfg = readConfig(config, "b4a5ttle_buff_cfg")?.["1"] || {};
    const hero11 = readConfig(config, "h4e5ro_cfg")?.["11"] || {};
    for (const grp of multiSim.o2b3jects) {
      for (const u of grp.h2e3ros) {
        assert.equal(u.m2t3ype, 1, "combat unit must have m2t3ype=1 so zhsgd.initSizeHeros spawns it");
        assert.ok(hero11[String(u.b2a3seid * 10 + 1)]?.m2d3id, `b2a3seid ${u.b2a3seid} must resolve in h4e5ro_cfg[11]`);
      }
    }
    for (const rd of multiSim.r2o3unds) {
      for (const act of rd.a2c3ts) {
        for (const b of act.b2u3ffs) {
          assert.ok(b.a2c3ttp === 0 || b.a2c3ttp === 1 || b.a2c3ttp === 3, `unexpected a2c3ttp=${b.a2c3ttp}`);
          assert.ok(buffCfg[String(fromInt64(b.b2u3ffid))], `buff ${b.b2u3ffid} must exist in b4a5ttle_buff_cfg[1]`);
        }
        for (const attrEntry of act.a2t3trs) {
          for (const kv of attrEntry.t2a3rattrs) {
            if (attrEntry.s2u3border === 1) {
              assert.ok(kv.k2e3y === 2 || kv.k2e3y === 3, `preCut damage key must be 2 or 3, got ${kv.k2e3y}`);
              assert.ok(fromInt64(kv.v2a3l) < 0, "preCut damage value must be negative");
            } else if (kv.k2e3y === 5) {
              assert.ok(fromInt64(kv.v2a3l) > 0, "heal delta k=5 must be positive");
            }
          }
        }
      }
    }

    const r30003 = (await call(s1, 30003, { b2a3ttle_type: 1, r2o3und_start: 1, r2o3und_end: 20 })).res;
    assert.ok(r30003.r2o3unds.length >= 2, "30003 should return recorded rounds");
    assert.equal(r30003.r2o3unds[0].r2o3und, 1);
    const firstAct = r30003.r2o3unds[0].a2c3ts[0];
    assert.ok(firstAct.o2r3der >= 1);
    assert.ok(firstAct.a2t3kid > 0);
    assert.ok(firstAct.a2t3trs.length >= 1);
    assert.ok(firstAct.a2t3trs.length >= 2, "first act should include preCut damage + post-hit HP sync / anger delta");
    assert.ok(firstAct.a2t3trs.every((e) => e.t2a3rattrs.length >= 1));
    assert.ok(Array.isArray(firstAct.b2u3ffs));
    assert.ok(Array.isArray(firstAct.b2e3at_orders));
    assert.ok(firstAct.b2e3at_orders.length >= 1 && firstAct.b2e3at_orders[0].o2r3ders.length >= 1);
    assert.ok(Array.isArray(firstAct.l2o3ok_plays));

    // 回合范围过滤生效
    const r30003Slice = (await call(s1, 30003, { b2a3ttle_type: 1, r2o3und_start: 2, r2o3und_end: 2 })).res;
    assert.equal(r30003Slice.r2o3unds.length, 1);
    assert.equal(r30003Slice.r2o3unds[0].r2o3und, 2);

    const r30020 = (await call(s1, 30020, { r2e3play_id: 2025 })).res;
    assert.equal(fromInt64(r30020.r2e3play_id), 2025);
    assert.equal(r30020.r2e3sult, 1);
    assert.equal(r30020.o2b3jects.length, 2);
    assert.ok(r30020.p2_3stat.length >= 2);
    assert.ok(r30020.r2o3und_end >= 1);

    // 30040 真实玩家 PvP 单位 ID 不冲突，且回放可由 30020 读回
    const pk = (await call(s1, 30040, { t2a3r_id: p2.id })).res;
    assert.equal(pk.c2o3de, 1);
    assert.equal(pk.o2b3jects.length, 2);
    const allIds = [...pk.o2b3jects[0].h2e3ros, ...pk.o2b3jects[1].h2e3ros].map((u) => u.i2d);
    assert.equal(new Set(allIds).size, allIds.length, "PvP unit IDs must be globally unique");
    const pkReplay = (await call(s1, 30020, { r2e3play_id: pk.r2e3play_id })).res;
    assert.equal(pkReplay.o2b3jects.length, 2);
    assert.ok(pkReplay.r2o3und_end >= 1);

    // 校验 999999（主角，无技能）兜底技能不为 0（防止 zhsgd.calPreCut(undefined) 崩溃）
    const protagonistSim = simulateBattle({
      player: p1,
      config,
      atkHeroes: [{ i2d: 1, b2a3se_id: 999999, l2e3vel: 1, s2t3ar: 1, f2c: 2000 }],
      enemyFc: 1000,
      playId: 3100,
      battleType: 2,
      maxRounds: 3,
      saveReplay: false,
    });
    for (const rd of protagonistSim.r2o3unds) {
      for (const act of rd.a2c3ts) {
        if (act.s2k3iorder > 0) assert.ok(fromInt64(act.s2k3iid) > 0, "active skill action must carry non-zero skill ID");
      }
    }

    // 校验护盾 buff（3001）使用 k2e3y=61（zhsgd.buffEvt 设置护盾值，而非仅 attrsEvt 识别的 45）
    for (const rd of multiSim.r2o3unds) {
      for (const act of rd.a2c3ts) {
        for (const b of act.b2u3ffs) {
          if (fromInt64(b.b2u3ffid) === 3001) {
            assert.ok(b.t2a3rattrs.some((kv) => kv.k2e3y === 61), "shield buff must emit k2e3y=61");
            assert.equal(b.t2a3rattrs.some((kv) => kv.k2e3y === 45), false, "shield buff must not emit k2e3y=45");
          }
        }
      }
    }

    // 校验 30020 读取 Friend_3P2K(battleType=2) 战败回放时映射 r2e3sult=2（对齐 30040）
    p1.state.miscExt.battle.replays["3101"] = {
      ...p1.state.miscExt.battle.replays[String(pk.r2e3play_id)],
      r2e3play_id: 3101,
      b2a3ttle_type: 2,
      r2e3sult: 0,
    };
    const pkLossReplay = (await call(s1, 30020, { r2e3play_id: 3101 })).res;
    assert.equal(pkLossReplay.r2e3sult, 2, "Friend_3P2K loss replay should map r2e3sult=2");

    // 诚实状态核对
    for (const id of [30003, 30008, 30009, 30012, 30020, 30021, 30040]) {
      assert.equal(dispatch.statusOf(id), "implemented", `expected ${id} status implemented`);
    }
    for (const id of [30004, 30005, 30006, 30010, 30011, 30013, 30031]) {
      assert.equal(dispatch.statusOf(id), "partial", `expected ${id} status partial`);
    }
  });

  await t.test("21600/21603/21606 修复 o4f5ficer_cfg i2c3on 崩溃，21601 真实 PvP 并通过 hub 推 21602+21614，scheduler 日重置生效", async () => {
    // 同步两玩家进 social DB
    await call(s1, 15611, {});
    await call(s2, 15611, {});
    const officerTbl = readConfig(config, "o4f5ficer_cfg")?.["1"];
    assert.ok(officerTbl, "o4f5ficer_cfg[1] should exist");

    const r21600 = (await call(s1, 21600)).res;
    assert.ok(r21600.e2n3emy_list.length >= 1);
    for (const e of r21600.e2n3emy_list) {
      const cfgRow = officerTbl[String(e.o2f3ficer)];
      assert.ok(cfgRow && cfgRow.i2c3on, `enemy o2f3ficer=${e.o2f3ficer} must resolve i2c3on in o4f5ficer_cfg[1]`);
    }
    const realIdx = r21600.e2n3emy_list.findIndex((e) => e.i2s3_robot === 0 && fromInt64(e.i2d) === p2.id);
    assert.ok(realIdx >= 0, "expected real opposing player p2 from social DB in arena list");

    // 21603 刷新并推 21604（同样合法 officer）
    const r21603 = await call(s1, 21603);
    assert.equal(r21603.res.c2o3de, 1);
    const p21604 = r21603.pushes.find((p) => p.id === 21604);
    assert.ok(p21604, "21603 should push 21604");
    for (const e of p21604.decoded.e2n3emy_list) {
      assert.ok(officerTbl[String(e.o2f3ficer)]?.i2c3on, "21604 officer must have i2c3on");
    }
    const challengeIdx = p21604.decoded.e2n3emy_list.findIndex((e) => e.i2s3_robot === 0 && fromInt64(e.i2d) === p2.id);
    assert.ok(challengeIdx >= 0, "real player p2 should still be present after refresh");

    // 挑战真实对手 p2，检查 hub 推送 21602 与 21614，以及防守方未读战报
    hubPushes.length = 0;
    s2.sent.length = 0;
    const fight = await call(s1, 21601, { i2n3dex: challengeIdx });
    assert.equal(fight.res.c2o3de, 1);
    const p30001 = fight.pushes.find((p) => p.id === 30001);
    assert.ok(p30001, "21601 (non-skip) should push 30001 before 21602/21609");
    assert.equal(p30001.decoded.b2a3ttle_type, 3, "arena battle_type must match bc1eBzZdTp.ArenaFig3h2t=3");
    assert.equal(p30001.decoded.p2l3ayers.length, 2);
    assert.ok(p30001.decoded.r2d3infos.length >= 1);
    assert.ok(fight.pushes.findIndex((p) => p.id === 30001) < fight.pushes.findIndex((p) => p.id === 21609));
    assert.ok(fight.pushes.some((p) => p.id === 21602));
    assert.ok(fight.pushes.some((p) => p.id === 21609));
    assert.ok(hubPushes.some((p) => p.pid === p2.id && p.id === 21602), "defender should receive 21602 via hub");
    assert.ok(hubPushes.some((p) => p.pid === p2.id && p.id === 21614), "defender should receive 21614 via hub");
    assert.ok(s2.sent.some((m) => m.id === 21602), "online defender session received 21602");

    // 21600 对防守方显示未读战报；21606 返回合法 officer 并清除未读标记
    const def21600Before = (await call(s2, 21600)).res;
    assert.equal(def21600Before.l2o3g_read_st, 1);
    const def21606 = (await call(s2, 21606)).res;
    assert.ok(def21606.l2o3g_list.length >= 1);
    for (const lg of def21606.l2o3g_list) {
      assert.ok(officerTbl[String(lg.a2t3k_officer)]?.i2c3on, "21606 atk_officer must have i2c3on");
      assert.ok(officerTbl[String(lg.d2e3f_officer)]?.i2c3on, "21606 def_officer must have i2c3on");
    }
    const def21600After = (await call(s2, 21600)).res;
    assert.equal(def21600After.l2o3g_read_st, 0);

    // scheduler arena-daily-reset 跨天重置并推送 21614
    assert.ok(scheduler.listJobs().includes("arena-daily-reset"));
    p1.state.battle.arena.day = "2020-01-01";
    p1.state.battle.arena.dailyTimes = 5;
    hubPushes.length = 0;
    await scheduler.runTick(Date.now() + 2 * 86400 * 1000);
    assert.equal(p1.state.battle.arena.dailyTimes, 0);
    assert.ok(hubPushes.some((p) => p.pid === p1.id && p.id === 21614), "scheduler daily reset should push 21614");
  });

  await t.test("12506 修复 bc1p12506r 读取 g2i3ft_list[0].g2i3ft_id 崩溃", async () => {
    const giftTbl = readConfig(config, "a4c5tivity_gift_cfg")?.["2"];
    assert.ok(giftTbl, "a4c5tivity_gift_cfg[2] should exist");
    const r12506 = (await call(s1, 12506)).res;
    assert.ok(Array.isArray(r12506.g2i3ft_list) && r12506.g2i3ft_list.length >= 1, "12506 g2i3ft_list must be non-empty");
    const gid = r12506.g2i3ft_list[0].g2i3ft_id;
    const row = giftTbl[String(gid)];
    assert.ok(row, `12506 g2i3ft_id=${gid} must exist in a4c5tivity_gift_cfg[2]`);
    assert.ok(typeof row.a2w3ard === "string" && row.a2w3ard.length > 0, "gift row must have a2w3ard");
    assert.ok(Number(row.l2i3mit_num) > 0, "gift row must have positive l2i3mit_num");
  });

  await t.test("16806 与 15904 在胜利后返回真实战报与通关阵容", async () => {
    const dRes = await call(s1, 16802, { d2u3n_id: 101, g2u3ard: 1010001, trial_list: [], is_battle_skip: 1 });
    assert.equal(dRes.res.c2o3de, 1);
    assert.equal(dRes.res.g2u3ard, 1010001);
    const dRep = (await call(s1, 16806, { d2u3n_id: 101, g2u3ard: 1010001 })).res;
    assert.equal(dRep.p2o3s_list.length, 1);
    assert.equal(dRep.p2o3s_list[0].g2u3ard, 1010001);
    assert.ok(dRep.p2o3s_list[0].h2e3ro_list.length >= 1);
    assert.ok(dRep.p2o3s_list[0].c2a3mp_fc > 0);
    assert.notEqual(dRep.p2o3s_list[0].r2e3play_id, "0~0");

    const sRes = await call(s1, 15901, { g2u3ard: 1001, trial_list: [], aid_list: [] });
    assert.equal(sRes.res.c2o3de, 1);
    assert.equal(sRes.res.a2d3d_star, 3);
    const sRep = (await call(s1, 15904, { g2u3ard: 1001 })).res;
    assert.equal(sRep.g2u3ard, 1001);
    assert.equal(sRep.p2o3s_list.length, 1);
    assert.ok(sRep.p2o3s_list[0].h2e3ro_list.length >= 1);
    assert.ok(sRep.p2o3s_list[0].c2a3mp_fc > 0);
    assert.notEqual(sRep.p2o3s_list[0].r2e3play_id, "0~0");
  });

  await t.test("11501 从社交库读取真实排名玩家列表", async () => {
    // 触发 social DB 同步两玩家快照
    await call(s1, 15611, {});
    await call(s2, 15611, {});
    const r = (await call(s1, 11501, { t2y3pe: 2 })).res;
    assert.equal(r.t2y3pe, 2);
    assert.equal(r.r2a3nk_award_list.length, 1);
    const ranked = r.r2a3nk_award_list[0].l2i3st;
    assert.ok(ranked.length >= 2);
    assert.equal(ranked[0].r2a3nk, 1);
    assert.equal(ranked[0].n2a3me, "榜单高手");
    assert.equal(ranked[1].r2a3nk, 2);
    assert.equal(ranked[1].n2a3me, "引擎主角");
  });

  await t.test("13000/13001/13003/13004 接入 g4u5ild_build_cfg 并幂等发放工资奖励", async () => {
    const cr = (await call(s1, 15303, { n2a3me: "测试战团", i2c3on: 1, c2o3ntent: "test" })).res;
    assert.equal(cr.r2e3s, 1);

    const info = (await call(s1, 13000)).res;
    assert.ok(info.b2u3ild_level >= 1);
    assert.ok(info.t2a3sks.length >= 1);
    assert.ok(info.d2a3y_ratio > 0);
    assert.ok(info.r2a3nk_ratio > 0);
    assert.ok(info.r2e3set_tick > 0);

    // 领取任务 1（每日登录，t2a3rget=1，b2u3ild_val=10）；重复领取不应重复累加
    const c1 = (await call(s1, 13001, { t2a3sk_id: 1 })).res;
    assert.equal(c1.c2o3de, 1);
    const bv1 = fromInt64(c1.b2u3ild_val);
    assert.ok(bv1 >= 10, `expected build_val >= 10, got ${c1.b2u3ild_val}`);
    const c2 = (await call(s1, 13001, { t2a3sk_id: 1 })).res;
    assert.equal(fromInt64(c2.b2u3ild_val), bv1, "13001 task claim should be idempotent");

    const members = (await call(s1, 13003)).res;
    assert.equal(members.l2i3st.length, 1);
    assert.equal(members.l2i3st[0].r2a3nk, 1);
    assert.ok(members.l2i3st[0].d2a3y_ratio > 0);
    assert.ok(members.l2i3st[0].r2a3nk_ratio > 0);

    const donateBefore = getCurrency(p1.state.core, "d2o3nate");
    const pay1 = (await call(s1, 13004, { p2l3ayer_id: p1.id, r2e3ward_type: 1 })).res;
    assert.equal(pay1.c2o3de, 1);
    const donateAfter1 = getCurrency(p1.state.core, "d2o3nate");
    assert.ok(donateAfter1 > donateBefore, "13004 should grant currency reward from g4u5ild_build_cfg[2]");
    const pay2 = (await call(s1, 13004, { p2l3ayer_id: p1.id, r2e3ward_type: 1 })).res;
    assert.equal(pay2.c2o3de, 1);
    assert.equal(getCurrency(p1.state.core, "d2o3nate"), donateAfter1, "13004 payout must be idempotent");
  });

  await t.test("13304 返回真实 globalBuildBonus 计算的 build_rate", async () => {
    const { city } = ensureCityState(p1);
    const baseRate = (await call(s1, 13304)).res.build_rate;
    assert.equal(baseRate, 0);

    // 激活 2010 号建筑 2 级（global_add_att.all_build_eff_add = 1000）
    const b2010 = city.buildings.find((b) => Number(b.id) === 2010);
    assert.ok(b2010, "expected official building 2010 in city");
    b2010.state = ARCH_STATE.USE;
    b2010.level = 2;
    store.savePlayer(p1);

    const bonusRate = (await call(s1, 13304)).res.build_rate;
    assert.equal(bonusRate, 1000);
  });

  await t.test("16400/16401 叠加主城建筑与繁荣度加成", async () => {
    // 准备一个不含全局加成/繁荣度的基线
    const { city } = ensureCityState(p1);
    const b2010 = city.buildings.find((b) => Number(b.id) === 2010);
    b2010.state = ARCH_STATE.TO_REPAIR;
    b2010.level = 0;
    p1.state.core.currency.prosperity = 0;
    const nowSec = Math.floor(Date.now() / 1000);
    if (!p1.state.battle) p1.state.battle = {};
    if (!p1.state.battle.mainline) p1.state.battle.mainline = {};
    p1.state.battle.mainline.hangUp = { gainTime: nowSec - 3600, freeUsed: 0, paidUsed: 0, doneCount: 0, fastCount: 0, repairCount: 0 };
    store.savePlayer(p1);

    const baseView = (await call(s1, 16400)).res;
    assert.ok(baseView.s2u3m_goods.length >= 1);
    const baseTotal = baseView.s2u3m_goods.reduce((s, g) => s + Number(g.n2u3m || 0), 0);

    // 激活 2010 建筑 2 级 (+10%) + 繁荣度 2000 (+20%) => 总计约 +30%
    b2010.state = ARCH_STATE.USE;
    b2010.level = 2;
    p1.state.core.currency.prosperity = 2000;
    store.savePlayer(p1);

    const bonusView = (await call(s1, 16400)).res;
    const bonusTotal = bonusView.s2u3m_goods.reduce((s, g) => s + Number(g.n2u3m || 0), 0);
    assert.ok(bonusTotal > baseTotal, `expected hangup bonus (${bonusTotal}) > base (${baseTotal})`);

    const claim = (await call(s1, 16401)).res;
    assert.equal(claim.c2o3de, 1);
    const claimedTotal = claim.g2o3ods.reduce((s, g) => s + Number(g.n2u3m || 0), 0);
    assert.equal(claimedTotal, bonusTotal);
  });

  await t.test("dispatch.unhandledHits 准确记录未注册协议命中次数", async () => {
    const fakeId = 59999;
    assert.equal(dispatch.handlers.has(fakeId), false);
    assert.equal(dispatch.unhandledHits.has(fakeId), false);
    await dispatch.handle(s1, fakeId, {});
    await dispatch.handle(s1, fakeId, {});
    const hit = dispatch.unhandledHits.get(fakeId);
    assert.ok(hit);
    assert.equal(hit.id, fakeId);
    assert.equal(hit.hits, 2);
    assert.equal(hit.hasSchema, false);
    assert.ok(hit.lastAt > 0);
  });

  await t.test("全程无 handler error 或 encode error", () => {
    assert.deepEqual(errors, []);
  });
});
