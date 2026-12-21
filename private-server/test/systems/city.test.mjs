// 主城建筑系统测试：真实 codec + 真实 config + 临时 dataDir/store + 真实 dispatcher，
// 注册 core/battle/social 三组（按 group-assignment 的真实归属）。
// 覆盖：13301 修复/升级/队列、13303 结算、13309 加速、13310 取消、13302/13311 推送；
// 13306 新建、13305 移动/修复、13319/13320/13321 背包、13323/13329 目录；
// 13312/13313/13314 产出、13315/13316/13330 英雄互斥、13401/13404/13405 读。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadProtocol, encodeFields, decodeFields } from "../../src/codec/index.js";
import { createStore } from "../../src/storage/index.js";
import { createDispatcher } from "../../src/systems/dispatch.js";
import { loadConfigs } from "../../src/config/index.js";
import core, { CORE_HANDLERS } from "../../src/systems/core/index.js";
import battle from "../../src/systems/battle/index.js";
import social from "../../src/systems/social/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../../..");
const gameRoot = path.resolve(process.env.XK_ROOT || path.resolve(projectRoot, ".."));
const GROUP_PATH = path.join(projectRoot, "integration/protocol-usage/group-assignment.json");

test("systems/city: 主城建筑修复/升级/队列/加速/取消/新建/背包/产出/英雄", async (t) => {
  const protocol = loadProtocol(path.join(gameRoot, "_meta", "xkpro.decoded.json"));
  const config = await loadConfigs(gameRoot);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xkc-city-"));
  t.after(() => { try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ } });
  const logs = [];
  const log = (m) => logs.push(String(m));
  const store = createStore({ dataDir, log });
  const account = store.getOrCreateAccount("u-city", { channel: "local" });
  const player = store.createPlayer("u-city", { name: "主城测试", sex: 1 });
  const dispatch = createDispatcher({ protocol, store, config, log });
  await core.register(dispatch, { store, config, protocol, log });
  await battle.register(dispatch, { store, config, protocol, log });
  await social.register(dispatch, { store, config, protocol, log });
  const session = {
    uid: account.uid,
    account,
    player,
    send(rid, obj) {
      const fields = protocol.s1toc2.get(rid);
      assert.ok(fields, `response id ${rid} has no s1toc2 schema`);
      const bytes = encodeFields(fields, obj);
      const decoded = decodeFields(fields, bytes);
      session.sent.push({ id: rid, obj, decoded });
    },
  };
  session.sent = [];
  async function call(id, data = {}) {
    session.sent.length = 0;
    await dispatch.handle(session, id, data || {});
    const list = session.sent.slice();
    const matched = list.filter((x) => x.id === id);
    return {
      res: matched.length ? matched[matched.length - 1].decoded : null,
      all: list,
      pushes: list.filter((x) => x.id !== id),
    };
  }
  const city = () => player.state.battle.city;
  const building = (uid) => city().buildings.find((b) => b.uid === uid);
  const wood = () => player.state.core.currency.wood;
  const nowSec = () => Math.floor(Date.now() / 1000);
  const forceFinish = (uid) => {
    const b = building(uid);
    b.finish_tick = nowSec() - 1;
    return b;
  };
  const grantWood = (n) => {
    player.state.core.currency.wood = n;
  };

  await t.test("注册归属：core 70；battle 含 13300/13404；social 含 13303/13306/13310/13320/13321/13330/13332", () => {
    const groups = JSON.parse(fs.readFileSync(GROUP_PATH, "utf8")).groups;
    const coreIds = new Set(groups.core);
    const battleIds = new Set(groups.battle);
    const socialIds = new Set(groups.social);
    const coreReg = [...dispatch.handlers.keys()].filter((id) => CORE_HANDLERS.some((h) => h.id === id));
    assert.equal(coreReg.length, 70);
    for (const id of coreReg) assert.ok(coreIds.has(id), `${id} not core`);
    for (const id of [13300, 13404]) {
      assert.ok(battleIds.has(id));
      assert.ok(dispatch.handlers.has(id));
    }
    for (const id of [13303, 13306, 13310, 13320, 13321, 13330, 13332]) {
      assert.ok(socialIds.has(id), `${id} not social`);
      assert.ok(dispatch.handlers.has(id), `${id} not registered`);
    }
    // 推送 id 不注册为请求 handler，仅通过 ctx.send 发出
    for (const id of [13302, 13311, 13329]) assert.equal(dispatch.handlers.has(id), false);
  });

  await t.test("13300/13304/13307 初始读：官方 38 个 state=1 建筑、队列上限 1", async () => {
    const r = await call(13300);
    assert.equal(r.res.architectures.length, 38);
    assert.ok(r.res.architectures.every((b) => b.state === 1));
    const rate = await call(13304);
    assert.equal(rate.res.build_rate, 0);
    const meta = await call(13307);
    assert.equal(meta.res.arch_count, 1);
    assert.equal(meta.res.build_arch_count, 0);
    assert.equal(meta.res.hero_count, 2);
    assert.equal(meta.res.settled_hero_count, 0);
    // 未修复任何仓库(2003 level=0)时，应回退到官方 store_base，不能把产出上限压成 0
    const wh0 = await call(13401);
    const wood0 = wh0.res.list.find((x) => x.id === 34);
    assert.ok(wood0 && wood0.limit === 10000, `未修仓库时木材上限应回退 store_base(10000)，实际: ${JSON.stringify(wh0.res.list)}`);
  });

  await t.test("13301 修复→13309 免费加速结算；推 13311/13302/13307/11101；推进主线修复任务", async () => {
    // 推进主线到 102（修复住房）：击杀 t2a3sk_id=101 的引导怪 4/5，领取 101
    player.state.battle.guides = player.state.battle.guides || { completed: {}, current: 0 };
    player.state.battle.guides.completed = {
      ...(player.state.battle.guides.completed || {}),
      "100045": 1,
    };
    assert.equal((await call(13417, { id: 4 })).res.c2o3de, 1);
    assert.equal((await call(13417, { id: 5 })).res.c2o3de, 1);
    const beforeClaim = await call(16030);
    assert.equal(beforeClaim.res.sign, 1);
    assert.equal(beforeClaim.res.task_list[0].id, 101);
    assert.equal((await call(16031, { id: 101 })).res.c2o3de, 1);
    const next = await call(16030);
    assert.equal(next.res.task_list[0].id, 102);

    const beforeWood = wood();
    const start = await call(13301, { uid: 113 });
    assert.equal(start.res.c2o3de, 1, JSON.stringify(start.res));
    assert.equal(start.res.state, 2);
    assert.equal(start.res.total_sec, 2);
    assert.ok(start.res.finish_tick >= nowSec());
    assert.equal(wood(), beforeWood - 100);
    assert.ok(start.pushes.some((p) => p.id === 13311 && p.decoded.archs.some((a) => a.uid === 113 && a.state === 2)));
    assert.ok(start.pushes.some((p) => p.id === 13302 && p.decoded.datas.some((d) => d.uid === 113)));
    const meta = await call(13307);
    assert.equal(meta.res.build_arch_count, 1);
    // 队列已满：另一座可修复建筑(仓库117)不能同时开工
    const blocked = await call(13301, { uid: 117 });
    assert.equal(blocked.res.c2o3de, 0);
    assert.match(blocked.res.m2s3g, /队列/);
    // 未到 finish_tick：13303 拒绝
    const early = await call(13303, { uid: 113 });
    assert.equal(early.res.c2o3de, 0);
    // 加速：剩余 2 秒 <= acc_free(60)，免费加速直接完成并结算
    const speed = await call(13309, { uid: 113, type: 3, propct: 0, money: 0 });
    assert.equal(speed.res.c2o3de, 1, JSON.stringify(speed.res));
    assert.equal(speed.res.state, 8);
    assert.equal(building(113).level, 1);
    assert.equal(building(113).state, 8);
    assert.equal(building(113).prosperity, 20);
    assert.ok(speed.pushes.some((p) => p.id === 13311 && p.decoded.archs.some((a) => a.uid === 113 && a.state === 8 && a.level === 1)));
    // 奖励幂等：再次 13303 失败
    const again = await call(13303, { uid: 113 });
    assert.equal(again.res.c2o3de, 0);
    // 主线 102（修复住房）应完成
    const after = await call(16030);
    assert.equal(after.res.task_list[0].id, 102);
    assert.equal(after.res.task_list[0].status, 1, "13301→13309 结算住房应推进主线 102");
  });

  await t.test("13301 升级：扣升级成本、state=6、13309 用道具加速、13303 结算到 level2；13310 取消回滚并退款", async () => {
    grantWood(5000);
    player.state.economy = player.state.economy || {};
    player.state.economy.officer = { level: 6, progress: {}, claimed: {} };
    const before = wood();
    const up = await call(13301, { uid: 113 });
    assert.equal(up.res.c2o3de, 1, JSON.stringify(up.res));
    assert.equal(up.res.state, 6);
    assert.equal(wood(), before - 200);
    const b = building(113);
    assert.equal(b.state, 6);
    const remain = b.finish_tick - nowSec();
    assert.ok(remain > 60 && remain <= 120);
    // 用 1 个时光沙漏(20110104)加速 60 秒
    const hourglassBefore = player.state.core.bag.items
      .filter((it) => it.b2a3se_id === 20110104).reduce((n, it) => n + it.n2u3m, 0);
    const speed = await call(13309, { uid: 113, type: 1, propct: 1, money: 0 });
    assert.equal(speed.res.c2o3de, 1, JSON.stringify(speed.res));
    assert.equal(speed.res.state, 6);
    const hourglassAfter = player.state.core.bag.items
      .filter((it) => it.b2a3se_id === 20110104).reduce((n, it) => n + it.n2u3m, 0);
    assert.equal(hourglassAfter, hourglassBefore - 1);
    forceFinish(113);
    const done = await call(13303, { uid: 113 });
    assert.equal(done.res.c2o3de, 1, JSON.stringify(done.res));
    assert.equal(done.res.level, 2);
    assert.equal(done.res.state, 8);
    assert.equal(building(113).prosperity, 40);

    // 13310 取消：再起一次升级（level2->3 需 city_lev8、成本 1000 木材），取消后回到 Use 并返还成本
    player.state.economy.officer = { level: 12, progress: {}, claimed: {} };
    const woodBeforeCancel = wood();
    const up2 = await call(13301, { uid: 113 });
    assert.equal(up2.res.c2o3de, 1, JSON.stringify(up2.res));
    assert.equal(up2.res.state, 6);
    assert.equal(wood(), woodBeforeCancel - 1000);
    const cancel = await call(13310, { uid: 113 });
    assert.equal(cancel.res.c2o3de, 1, JSON.stringify(cancel.res));
    assert.equal(cancel.res.state, 8);
    assert.equal(wood(), woodBeforeCancel);
    assert.equal(building(113).state, 8);
    assert.equal(building(113).level, 2);
  });

  await t.test("13306 新建/13303 结算/13329 目录推送；重复上限与取消退款", async () => {
    grantWood(5000);
    // 先新建再取消：建筑移除、成本返还、state=0
    const woodBeforeBuild = wood();
    const first = await call(13306, { id: 2003, pos_x: 10, pos_y: 10, direction: 1 });
    assert.equal(first.res.c2o3de, 1, JSON.stringify(first.res));
    const firstUid = first.res.arch[0].uid;
    assert.ok(firstUid >= 139);
    assert.equal(wood(), woodBeforeBuild - 100);
    const cancel = await call(13310, { uid: firstUid });
    assert.equal(cancel.res.c2o3de, 1, JSON.stringify(cancel.res));
    assert.equal(cancel.res.state, 0);
    assert.equal(building(firstUid), undefined);
    assert.equal(wood(), woodBeforeBuild);

    const start = await call(13306, { id: 2003, pos_x: 10, pos_y: 10, direction: 1 });
    assert.equal(start.res.c2o3de, 1, JSON.stringify(start.res));
    assert.equal(start.res.arch.length, 1);
    const uid = start.res.arch[0].uid;
    assert.ok(uid >= 139);
    assert.equal(start.res.arch[0].state, 4);
    assert.equal(start.res.arch[0].id, 2003);
    assert.ok(start.pushes.some((p) => p.id === 13329 && p.decoded.type === 2 && p.decoded.arch_id === 2003 && p.decoded.have_count === 2));
    assert.equal(building(uid).state, 4);
    // 队列占用时：可新建的装饰建筑(6101)也因队列已满被拒
    const blocked = await call(13306, { id: 6101, pos_x: 30, pos_y: 20, direction: 1 });
    assert.equal(blocked.res.c2o3de, 0);
    assert.match(blocked.res.m2s3g, /队列/);
    const early = await call(13303, { uid });
    assert.equal(early.res.c2o3de, 0);
    forceFinish(uid);
    const done = await call(13303, { uid });
    assert.equal(done.res.c2o3de, 1);
    assert.equal(done.res.level, 1);
    assert.equal(done.res.state, 8);
    assert.equal(building(uid).prosperity, 10);
    // 同 id 上限 2（已有 uid117 + 新建）：再建失败
    const over = await call(13306, { id: 2003, pos_x: 20, pos_y: 20, direction: 1 });
    assert.equal(over.res.c2o3de, 0);
    assert.match(over.res.m2s3g, /上限/);
    const cat = await call(13323, { type: 2 });
    assert.equal(cat.res.type, 2);
    const row = cat.res.archs.find((x) => x.arch_id === 2003);
    assert.ok(row);
    assert.equal(row.have_count, 2);
    assert.equal(row.max_count, 2);
    const row2006 = cat.res.archs.find((x) => x.arch_id === 2006);
    assert.equal(row2006.have_count, 1);
    assert.equal(row2006.max_count, 1);
  });

  await t.test("13305 修复(保持原行为)/移动", async () => {
    grantWood(5000);
    const before = wood();
    const repair = await call(13305, { uid: 114, pos_x: 65, pos_y: 78, direction: 1 });
    assert.equal(repair.res.c2o3de, 1);
    assert.equal(building(114).state, 8);
    assert.equal(building(114).level, 1);
    assert.equal(wood(), before - 100);
    const repeat = await call(13305, { uid: 114, pos_x: 65, pos_y: 78, direction: 1 });
    assert.equal(repeat.res.c2o3de, 0);
    // 移动到空闲位置
    const move = await call(13305, { uid: 114, pos_x: 5, pos_y: 5, direction: 2 });
    assert.equal(move.res.c2o3de, 1, JSON.stringify(move.res));
    assert.equal(building(114).pos_x, 5);
    assert.equal(building(114).pos_y, 5);
    assert.equal(building(114).direction, 2);
    // 原地旋转（仅 direction 变化）也走 13305 布局语义
    const rotate = await call(13305, { uid: 114, pos_x: 5, pos_y: 5, direction: 3 });
    assert.equal(rotate.res.c2o3de, 1, JSON.stringify(rotate.res));
    assert.equal(building(114).direction, 3);
    assert.equal(building(114).pos_x, 5);
  });

  await t.test("13319/13320/13321 建筑背包收放", async () => {
    // uid113 已修复且 level2，可放入背包
    const pack = await call(13320, { uid: 113 });
    assert.equal(pack.res.c2o3de, 1, JSON.stringify(pack.res));
    assert.equal(pack.res.id, 2004);
    assert.equal(building(113), undefined);
    const read = await call(13319);
    const group = read.res.pack_archs.find((g) => g.arch_id === 2004);
    assert.ok(group);
    assert.ok(group.uids.some((u) => u.uid === 113));
    const placed = await call(13321, { uid: 113, pos_x: 65, pos_y: 74, direction: 1 });
    assert.equal(placed.res.c2o3de, 1, JSON.stringify(placed.res));
    assert.equal(placed.res.archs[0].uid, 113);
    assert.equal(placed.res.archs[0].state, 8);
    assert.ok(building(113));
    assert.equal(building(113).pos_x, 65);
    const read2 = await call(13319);
    assert.equal(read2.res.pack_archs.some((g) => g.uids.some((u) => u.uid === 113)), false);
  });

  await t.test("13312/13313/13314 产出：产出详情、预览、收取与 77 进度事件", async () => {
    grantWood(5000);
    // 1004 集市 uid107 修复到 level1，产出 34 木材 10/60s
    const repair = await call(13305, { uid: 107, pos_x: 69, pos_y: 74, direction: 1 });
    assert.equal(repair.res.c2o3de, 1, JSON.stringify(repair.res));
    const b = building(107);
    assert.ok(b.output_tick > 0 && b.output_tick <= nowSec() - 300, "修复完成应预置 init_arch_prev_output(300s) 产出");
    const initPreview = await call(13313, { uid: 107 });
    assert.equal(initPreview.res.c2o3de, 1);
    const initItem = initPreview.res.items.find((x) => x.base_id === 34);
    assert.ok(initItem && initItem.count >= 50, `应立即有 5 个周期产出(>=50)，实际: ${JSON.stringify(initPreview.res.items)}`);
    const view = await call(13312, { uid: 107 });
    assert.equal(view.res.c2o3de, 1, JSON.stringify(view.res));
    assert.equal(view.res.base_output, 10000);
    assert.equal(view.res.per_output, 10000);
    assert.equal(view.res.max_sec, 43200);
    assert.equal(view.res.prosperity, 10);
    const before = wood();
    b.output_tick = nowSec() - 180;
    const preview = await call(13313, { uid: 107 });
    assert.equal(preview.res.c2o3de, 1);
    const item = preview.res.items.find((x) => x.base_id === 34);
    assert.ok(item, JSON.stringify(preview.res.items));
    assert.equal(item.count, 30);
    player.state.economy = player.state.economy || {};
    player.state.economy.officer = { level: 1, progress: {}, claimed: {} };
    const collect = await call(13314, { uid: 107 });
    assert.equal(collect.res.c2o3de, 1, JSON.stringify(collect.res));
    assert.ok(Math.abs(collect.res.output_tick - nowSec()) <= 2, "output_tick 应为收取时刻");
    assert.equal(wood(), before + 30);
    assert.equal(player.state.economy.officer.progress["202"], 1, "收取产出推进官职任务 202(type=77)");
    const preview2 = await call(13313, { uid: 107 });
    assert.equal(preview2.res.items.reduce((n, x) => n + x.count, 0), 0);
    // 仓库上限：wood 已接近 100000 上限时，预览/收取被截断到剩余空间
    grantWood(99995);
    b.output_tick = nowSec() - 180;
    const capped = await call(13313, { uid: 107 });
    const cappedWood = capped.res.items.find((x) => x.base_id === 34);
    assert.equal(cappedWood.count, 5, "仓库上限应截断产出");
    const collect2 = await call(13314, { uid: 107 });
    assert.equal(collect2.res.c2o3de, 1);
    assert.equal(wood(), 100000);
    b.output_tick = nowSec() - 180;
    const full = await call(13313, { uid: 107 });
    assert.equal(full.res.items.reduce((n, x) => n + x.count, 0), 0, "仓库已满不产出可收取物品");
  });

  await t.test("13315/13316/13330 英雄进驻互斥、13307 settled_hero_count、13312 hero_ids", async () => {
    grantWood(5000);
    player.state.economy = player.state.economy || {};
    player.state.economy.officer = { level: 12, progress: {}, claimed: {} };
    // 1004 已修复，有 3 个英雄槽
    const list = await call(13315, { uid: 107 });
    assert.equal(list.res.c2o3de, 1);
    const hero = list.res.heros[0];
    assert.ok(hero);
    assert.equal(hero.state, 1);
    const set = await call(13316, { uid: 107, heros: [{ hero_id: hero.hero_id, pos: 1 }] });
    assert.equal(set.res.c2o3de, 1, JSON.stringify(set.res));
    assert.equal(set.res.heros.length, 1);
    assert.equal(set.res.hero_add_rate, 400);
    const meta = await call(13307);
    assert.equal(meta.res.settled_hero_count, 1);
    const prod = await call(13312, { uid: 107 });
    assert.equal(prod.res.hero_ids.length, 1);
    assert.equal(prod.res.hero_ids[0].hero_id, hero.hero_id);
    assert.equal(prod.res.hero_add_rate, 400);
    assert.equal(prod.res.per_output, 10400);
    // 另一座建筑尝试进驻同一英雄 -> 互斥拒绝
    const repair2 = await call(13305, { uid: 108, pos_x: 46, pos_y: 86, direction: 1 });
    assert.equal(repair2.res.c2o3de, 1, JSON.stringify(repair2.res));
    const conflict = await call(13316, { uid: 108, heros: [{ hero_id: hero.hero_id, pos: 1 }] });
    assert.equal(conflict.res.c2o3de, 0);
    assert.match(conflict.res.m2s3g, /其他建筑/);
    const view = await call(13315, { uid: 108 });
    const other = view.res.heros.find((h) => h.hero_id === hero.hero_id);
    assert.equal(other.state, 3);
    assert.equal(other.arch_uid, 107);
    // 卸下
    const remove = await call(13330, { hero_id: hero.hero_id });
    assert.equal(remove.res.c2o3de, 1);
    const meta2 = await call(13307);
    assert.equal(meta2.res.settled_hero_count, 0);
  });

  await t.test("13332/13333 传送阵多产出/时间；13401/13404/13405 仓库、工坊、住房读取", async () => {
    player.state.economy.officer.level = 12;
    grantWood(100000);
    // 传送阵 uid101 修复（city_lev2）并读取多产出
    const tele = await call(13305, { uid: 101, pos_x: 74, pos_y: 68, direction: 1 });
    assert.equal(tele.res.c2o3de, 1, JSON.stringify(tele.res));
    const multi = await call(13332, { uid: 101 });
    assert.equal(multi.res.c2o3de, 1, JSON.stringify(multi.res));
    assert.equal(multi.res.output_list.length, 3);
    const coin = multi.res.output_list.find((x) => x.item_id === 2);
    assert.equal(coin.base_output, 40000);
    assert.ok(multi.res.max_sec > 0);
    const time = await call(13333, { uid: 101, sign: 1 });
    assert.equal(time.res.c2o3de, 1);
    assert.equal(time.res.max_sec, multi.res.max_sec);
    assert.equal(time.res.max_time, multi.res.max_sec);
    assert.ok(time.res.output_tick > 0);

    // 仓库：已建 2003 level1 -> limit 按 architecture2_cfg[1]
    const wh = await call(13401);
    assert.ok(Array.isArray(wh.res.list));
    const woodLimit = wh.res.list.find((x) => x.id === 34);
    assert.ok(woodLimit);
    assert.equal(woodLimit.limit, 100000);
    assert.equal(woodLimit.num, wood());

    // 住房上限：113(level2->6)+114(level1->3)+115(level0->0)+116(0) = 9
    const house = await call(13405);
    assert.equal(house.res.limit, 9);

    // 建筑工坊 uid120 需 city_lev9，修复到 level1 后读 13404
    const workFix = await call(13305, { uid: 120, pos_x: 81, pos_y: 34, direction: 1 });
    assert.equal(workFix.res.c2o3de, 1, JSON.stringify(workFix.res));
    const work = await call(13404, { uid: 120 });
    assert.equal(work.res.uid, 120);
    assert.equal(work.res.limit, 2);
    assert.equal(work.res.rate, 0);
    assert.deepEqual(work.res.hero_ids, []);
  });

  await t.test("全程无 dispatch handler error / encode error", () => {
    for (const [id, st] of dispatch.stats) {
      assert.equal(st.errors, 0, `handler ${id} errors=${st.errors}`);
    }
    assert.ok(!logs.some((l) => l.includes("handler error")), logs.join("\n"));
  });
});
