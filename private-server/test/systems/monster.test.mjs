// 主城怪 / Dmbl 战斗链：13414/13415/13416 → 12016(54) → 12015 → 13417 → 13418。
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
import { ensureCore } from "../../src/systems/core/state.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(__dirname, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");

test("systems/monster: 主城怪列表/打开/Dmbl/结算完整链", async (t) => {
  const protocol = loadProtocol(PROTO_PATH);
  const config = await loadConfigs(PROJECT_ROOT);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-monster-test-"));
  t.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });
  const logs = [];
  const log = (message) => logs.push(String(message));
  const store = createStore({ dataDir, log });
  const dispatch = createDispatcher({ protocol, store, config, log });
  await core.register(dispatch, { protocol, store, config, log });
  await battle.register(dispatch, { protocol, store, config, log });
  await social.register(dispatch, { protocol, store, config, log });
  store.getOrCreateAccount("monster-uid", { channel: "local" });
  const player = store.createPlayer("monster-uid", { name: "怪物测试", sex: 1 });
  const account = store.getAccount("monster-uid");
  ensureCore(player, config);
  const sent = [];
  const session = {
    uid: String(player.uid),
    account,
    player,
    send(id, obj) {
      const fields = protocol.s1toc2.get(id);
      assert.ok(fields, `s1toc2 missing fields for id ${id}`);
      const bytes = encodeFields(fields, obj);
      sent.push({ id, decoded: decodeFields(fields, bytes) });
    },
  };
  async function call(id, data = {}) {
    sent.length = 0;
    await dispatch.handle(session, id, data || {});
    const response = sent.find((m) => m.id === id);
    assert.ok(response, `id ${id} produced no response`);
    return { decoded: response.decoded, pushes: sent.filter((m) => m.id !== id), all: sent.slice() };
  }
  function noErrors() {
    for (const [id, st] of dispatch.stats) {
      assert.equal(st.errors, 0, `handler ${id} had ${st.errors} errors`);
    }
    assert.ok(!logs.some((line) => line.includes("handler error")), logs.join("\n"));
  }

  await t.test("13414/13415/13416：新号可用怪与引导条件", async () => {
    const killed = await call(13414);
    assert.deepEqual(killed.decoded.list, []);
    const list = await call(13415);
    assert.equal(list.decoded.sign, 1);
    const ids = list.decoded.list.map((x) => x.id);
    assert.ok(ids.includes(6) && ids.includes(7), "6/7 无引导条件可用");
    assert.ok(ids.includes(11) && ids.includes(15), "默认开放的浮空岛区域1 怪物可用");
    for (const id of [21, 22, 23, 24, 25, 31, 41, 55]) {
      assert.ok(!ids.includes(id), `未解锁区域怪 ${id} 不应出现在 13415`);
    }
    for (const id of [1, 2, 3, 4, 5]) {
      assert.ok(!ids.includes(id), `引导怪 ${id} 未解锁前不应可用`);
    }
    const open = await call(13416, { id: 6 });
    assert.equal(open.decoded.id, 6);
    assert.equal(open.decoded.unlock, 1, "客户端口径：unlock=1 表示已解锁可挑战");
    assert.ok(open.decoded.mon_fc > 0);
    const locked = await call(13416, { id: 1 });
    assert.equal(locked.decoded.unlock, 0, "客户端口径：unlock=0 表示锁定");
    const area1 = await call(13416, { id: 11 });
    assert.equal(area1.decoded.unlock, 1, "区域1 已开放");
    const area2 = await call(13416, { id: 21 });
    assert.equal(area2.decoded.unlock, 0, "区域2 未解锁时应锁定");
    const areaKill = await call(13417, { id: 21 });
    assert.equal(areaKill.decoded.c2o3de, 0, "未解锁区域怪 13417 应拒绝结算");
    noErrors();
  });

  await t.test("13324/13325/13326：真实区域状态、前置校验、奖励幂等与怪物联动", async () => {
    const before = await call(13324);
    const area = (res, id) => res.decoded.areas.find((a) => a.area_id === id);
    assert.deepEqual(Array.from(new Set(before.decoded.areas.map((a) => a.area_id))), [2, 3, 4, 5]);
    assert.equal(area(before, 1), undefined, "区域1 默认已解锁，应省略");
    assert.equal(area(before, 99), undefined, "主岛默认开放，应省略");
    assert.equal(area(before, 2).state, 1, "区域2 初始锁定");
    const cond2 = area(before, 2).conds.map((c) => c.key).sort();
    assert.deepEqual(cond2, ["city_lev", "main_guard"]);
    assert.ok(area(before, 2).conds.some((c) => c.is_finish === 0));
    const locked = await call(13326, { area_id: 2 });
    assert.equal(locked.decoded.c2o3de, 0, "不满足前置时 13326 应拒绝");
    const lockedAgain = await call(13415);
    assert.ok(!lockedAgain.decoded.list.some((x) => x.id === 21));

    // 满足区域2 门槛：领地5级 + 通关主线 105005（来自 main_task_cfg[2] type=83 任务505）
    player.state.economy = player.state.economy || {};
    player.state.economy.officer = { level: 5, progress: {}, claimed: {} };
    player.state.battle.mainline = {
      guard: 105005, city: 1, chapter: 0, rewarded: [], branches: {}, hangUp: {},
    };
    const ready = await call(13324);
    assert.equal(area(ready, 2).state, 2, "条件达成后区域2 应可解锁");
    assert.ok(area(ready, 2).conds.every((c) => c.is_finish === 1));
    const goldBefore = player.state.core.currency.g2o3ld;
    const unlock = await call(13326, { area_id: 2 });
    assert.equal(unlock.decoded.c2o3de, 1, JSON.stringify(unlock.decoded));
    assert.equal(unlock.decoded.area_id, 2);
    assert.equal(player.state.battle.areas.unlocked["2"], 1);
    assert.equal(player.state.core.currency.g2o3ld, goldBefore + 500, "发 g2a3in 奖励");
    const after = await call(13325);
    assert.equal(area(after, 2), undefined, "已解锁后 13325 应省略区域2");
    assert.deepEqual(after.decoded.areas.map((a) => a.area_id), [3, 4, 5]);
    const goldAfter = player.state.core.currency.g2o3ld;
    const unlockAgain = await call(13326, { area_id: 2 });
    assert.equal(unlockAgain.decoded.c2o3de, 1, "重复解锁应幂等成功");
    assert.equal(player.state.core.currency.g2o3ld, goldAfter, "幂等不重复发奖");

    const list = await call(13415);
    const ids = list.decoded.list.map((x) => x.id);
    assert.ok(ids.includes(21) && ids.includes(25), "区域2 解锁后其怪物应出现");
    assert.ok(!ids.includes(31), "区域3 仍未解锁");
    const open2 = await call(13416, { id: 21 });
    assert.equal(open2.decoded.unlock, 1, "区域2 解锁后怪 21 应为 unlock=1（可挑战）");
    const kill = await call(13417, { id: 21 });
    assert.equal(kill.decoded.c2o3de, 1, JSON.stringify(kill.decoded));
    const afterKill = await call(13415);
    assert.ok(!afterKill.decoded.list.some((x) => x.id === 21), "已击杀怪应过滤");
    noErrors();
  });

  await t.test("12016 只对 54/55 返回真实 Dmbl 队伍；普通模式仍 gameShow", async () => {
    const standard = await call(12016, {
      t2y3pe_list: [{ t2y3pe: 14, s2i3gn: 99, p2a3ram: "{}" }],
    });
    assert.equal(standard.decoded.l2i3st.length, 1);
    assert.equal(standard.decoded.l2i3st[0].s2i3gn, 99);

    const monster = await call(12016, {
      t2y3pe_list: [{ t2y3pe: 54, s2i3gn: 54, p2a3ram: '{"id":6}' }],
    });
    const item = monster.decoded.l2i3st[0];
    assert.equal(item.t2y3pe, 54);
    assert.equal(item.s2i3gn, 54);
    assert.ok(item.p2o3s_list.length > 0, "初始队伍应包含当前英雄");
    assert.equal(item.p2o3s_list[0].p2o3s, 1);
    assert.ok(item.e2n3emy_hero_list.length > 0, "12016 应返回敌方预览阵容");
    assert.ok(item.e2n3emy_name.length > 0, "12016 应返回敌方名称");
    assert.notEqual(item.e2n3emy_fc, "0~0", "12016 应返回非零敌方战力");
    const heroCfg11 = config.get("h4e5ro_cfg")?.["11"] || {};
    for (const eh of item.e2n3emy_hero_list) {
      assert.equal(eh.b2a3se_id, 900130, "arch monster 6 mid=900130001 应归一化为 h4e5ro_cfg base_id=900130");
      assert.ok(heroCfg11[String(eh.b2a3se_id * 10 + 1)]?.m2d3id, "敌方预览模型必须在 h4e5ro_cfg[11] 中存在");
      assert.ok(eh.p2o3s >= 1 && eh.p2o3s <= 6);
    }

    // 校验主线(1/1)、切磋(2/2)、竞技场(3/4)、地下城(5/3)、征战(26/15)、守卫(34/18)、守卫战(8/5)、深境试炼(36/21) 预览阵容
    const modes = await call(12016, {
      t2y3pe_list: [
        { t2y3pe: 1, s2i3gn: 1, p2a3ram: '{"id":101001}' },
        { t2y3pe: 2, s2i3gn: 2, p2a3ram: '{}' },
        { t2y3pe: 3, s2i3gn: 4, p2a3ram: '{"index":0}' },
        { t2y3pe: 5, s2i3gn: 3, p2a3ram: '{"id":101,"guard":1010001}' },
        { t2y3pe: 26, s2i3gn: 15, p2a3ram: '{"guard":1001}' },
        { t2y3pe: 34, s2i3gn: 18, p2a3ram: '{}' },
        { t2y3pe: 8, s2i3gn: 5, p2a3ram: '{"guard":1}' },
        { t2y3pe: 36, s2i3gn: 21, p2a3ram: '{"id":101,"guard":1010001}' },
      ],
    });
    assert.equal(modes.decoded.l2i3st.length, 8);
    for (const entry of modes.decoded.l2i3st) {
      assert.ok(entry.e2n3emy_hero_list.length > 0, `12016 mode ${entry.t2y3pe}/${entry.s2i3gn} 应返回敌方预览`);
      assert.ok(entry.e2n3emy_name.length > 0);
      assert.notEqual(entry.e2n3emy_fc, "0~0");
    }
    const confirmGuardJz = await call(12015, {
      l2i3st: [{ t2y3pe: 8, s2i3gn: 5, p2o3s_list: [{ p2o3s: 1, i2d: 1 }], b2e3ast_list: [], p2a3ram: '{"guard":1}' }],
    });
    assert.equal(confirmGuardJz.decoded.c2o3de, 1, "12015 should accept Guard3J2z (8/5)");

    // 冒险场景进入时发送 12016 { t2y3pe: 1, s2i3gn: 109 (conq) }，不能被降级为 gameShow(99)
    const conq = await call(12016, {
      t2y3pe_list: [{ t2y3pe: 1, s2i3gn: 109, p2a3ram: '{"i2d":0}' }],
    });
    assert.equal(conq.decoded.l2i3st[0].s2i3gn, 109, "conq(109) 必须原样返回以触发 saveTeam -> initMap");
    assert.ok(conq.decoded.l2i3st[0].p2o3s_list.length > 0, "conq(109) 应返回真实上阵队伍");

    // 12015 切换队伍顺序后，12016 必须返回新队伍顺序
    const heroList = ensureCore(player, config).core.heroes.list;
    if (heroList.length >= 2) {
      const hA = heroList[0].i2d;
      const hB = heroList[1].i2d;
      const sw = await call(12015, {
        l2i3st: [{
          t2y3pe: 1,
          s2i3gn: 1,
          p2o3s_list: [{ p2o3s: 1, i2d: hB }, { p2o3s: 2, i2d: hA }],
          b2e3ast_list: [],
          p2a3ram: '{"id":101001}',
        }],
      });
      assert.equal(sw.decoded.c2o3de, 1);
      const after = await call(12016, {
        t2y3pe_list: [{ t2y3pe: 1, s2i3gn: 1, p2a3ram: '{"id":101001}' }],
      });
      assert.deepEqual(
        after.decoded.l2i3st[0].p2o3s_list.slice(0, 2).map((x) => ({ p2o3s: x.p2o3s, i2d: x.i2d })),
        [{ p2o3s: 1, i2d: hB }, { p2o3s: 2, i2d: hA }],
      );
    }
    noErrors();
  });

  await t.test("12015 成功回显后 13417 结算：回包先于 13418，发奖/记录/推进/推送", async () => {
    const heroesBefore = ensureCore(player, config).core.heroes.list.length;
    const confirm = await call(12015, {
      l2i3st: [{
        t2y3pe: 54,
        s2i3gn: 54,
        p2o3s_list: [{ p2o3s: 1, i2d: 1 }],
        b2e3ast_list: [],
        p2a3ram: '{"id":6}',
      }],
    });
    assert.equal(confirm.decoded.c2o3de, 1);
    assert.equal(confirm.decoded.l2i3st.length, 1);
    assert.equal(confirm.decoded.l2i3st[0].t2y3pe, 54);

    const oldLevel = Number(player.level || 1);
    const expBefore = Number(ensureCore(player, config).core.currency.e2x3p || 0);
    const kill = await call(13417, { id: 6 });
    assert.equal(kill.all[0].id, 13417, "13417 回应应先于 30001/13418/11101/13415 推送");
    assert.equal(kill.decoded.c2o3de, 1);
    assert.equal(kill.decoded.id, 6);

    const war = kill.pushes.find((m) => m.id === 30001);
    assert.ok(war, "应推送 30001 启动回合动画");
    assert.equal(war.decoded.b2a3ttle_type, 34);
    assert.equal(war.decoded.r2e3sult, 1);
    assert.equal(war.decoded.m2a3pid, 101);
    assert.equal(war.decoded.p2l3ayers.length, 2);
    assert.ok(war.decoded.r2d3infos.length >= 1);
    const heroCfg11 = config.get("h4e5ro_cfg")?.["11"] || {};
    for (const pl of war.decoded.p2l3ayers) {
      for (const h of pl.h2e3ros) {
        assert.equal(h.m2t3ype, 1, "zhsgd 仅渲染 m2t3ype=1 单位");
        assert.ok(heroCfg11[String(h.b2a3seid * 10 + 1)]?.m2d3id, `30001 单位 ${h.b2a3seid} 必须在 h4e5ro_cfg[11] 中存在`);
      }
    }
    assert.ok(kill.pushes.findIndex((m) => m.id === 30001) < kill.pushes.findIndex((m) => m.id === 13418), "30001 应先于 13418 推送");

    const result = kill.pushes.find((m) => m.id === 13418);
    assert.ok(result, "应推送 13418 战斗结果");
    assert.equal(result.decoded.id, 6);
    assert.equal(result.decoded.r2e3sult, 1);
    assert.equal(result.decoded.b2a3ttle_type, 34);
    assert.ok(result.decoded.r2e3ward.length > 0, "13418 应带奖励");
    assert.ok(result.decoded.r2e3play_id && result.decoded.r2e3play_id !== "0~0");
    assert.ok(result.decoded.r2o3und_end >= 1);
    assert.ok(result.decoded.r2o3und_max >= 1);
    assert.ok(Array.isArray(result.decoded.o2b3jects) && result.decoded.o2b3jects.length === 2, "13418 应带真实双方单位");
    assert.ok(Array.isArray(result.decoded.p2_3stat) && result.decoded.p2_3stat.length > 0, "13418 应带真实战斗统计");
    assert.equal(result.decoded.old_l2e3v, oldLevel);
    assert.ok(result.decoded.l2e3v >= oldLevel);
    assert.ok(kill.pushes.some((m) => m.id === 11101), "应推送 11101 刷新角色");
    const lvIdx = kill.pushes.findIndex((m) => m.id === 11112);
    if (result.decoded.l2e3v > oldLevel) {
      assert.ok(lvIdx >= 0, "升级时 13417 应推送 11112 触发客户端 zjsj 升级弹窗");
      assert.equal(kill.pushes[lvIdx].decoded.l2e3v, result.decoded.l2e3v);
      assert.ok(kill.pushes.findIndex((m) => m.id === 30001) < lvIdx, "11112 应在 30001 后推送以便战后排队弹窗");
      assert.ok(kill.pushes.findIndex((m) => m.id === 11101) < lvIdx, "11112 应在 11101 后推送");
    } else {
      assert.equal(lvIdx, -1, "未升级时不应误推 11112");
    }
    assert.ok(kill.pushes.some((m) => m.id === 13415 && m.decoded.sign === 3), "应推送 13415 sign=3 移除怪");
    assert.equal(player.state.battle.archMonsters.killed["6"], 1);
    assert.equal(ensureCore(player, config).core.heroes.list.length, heroesBefore);
    assert.ok(Number(ensureCore(player, config).core.currency.e2x3p || 0) >= expBefore);

    const afterList = await call(13415);
    assert.ok(!afterList.decoded.list.some((x) => x.id === 6));
    const killed = await call(13414);
    assert.deepEqual(killed.decoded.list, [{ id: 21 }, { id: 6 }]);
    const again = await call(13417, { id: 6 });
    assert.equal(again.decoded.c2o3de, 0);
    noErrors();
  });

  await t.test("13417 升级时必推 11112(l2e3v) 且位于 30001/11101 之后", async () => {
    const expRow = config.get("e4x5p_cfg")?.["1"]?.[String(player.level)] || {};
    const need = Number(expRow.e2x3p || 100);
    const core = ensureCore(player, config).core;
    core.currency.e2x3p = Math.max(0, need - 1);
    const prevLv = Number(player.level || 1);
    const kill = await call(13417, { id: 7 });
    assert.equal(kill.decoded.c2o3de, 1);
    const result = kill.pushes.find((m) => m.id === 13418);
    assert.ok(result && result.decoded.l2e3v > prevLv, "monster 7 应触发升级");
    const lvIdx = kill.pushes.findIndex((m) => m.id === 11112);
    assert.ok(lvIdx >= 0, "升级必须推送 11112");
    assert.equal(kill.pushes[lvIdx].decoded.l2e3v, result.decoded.l2e3v);
    assert.ok(kill.pushes.findIndex((m) => m.id === 30001) < lvIdx, "30001 先于 11112");
    assert.ok(kill.pushes.findIndex((m) => m.id === 11101) < lvIdx, "11101 先于 11112");
    noErrors();
  });

  await t.test("guide_fin 完成后怪物 1 可用，未完成时 13417 拒绝", async () => {
    const before = await call(13417, { id: 1 });
    assert.equal(before.decoded.c2o3de, 0);
    if (!player.state.battle.guides) player.state.battle.guides = { completed: {} };
    if (!player.state.battle.guides.completed) player.state.battle.guides.completed = {};
    player.state.battle.guides.completed["100000"] = 1;
    const list = await call(13415);
    assert.ok(list.decoded.list.some((x) => x.id === 1));
    noErrors();
  });
});
