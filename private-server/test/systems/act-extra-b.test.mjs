// Activities Extra Batch B tests (48 protocol IDs: xkbstpctrl.ts 9 + dtlsctrl.ts 16 + xkwjmjctrl.ts 16 + 235xx missing 7).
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
import { createSessionHub } from "../../src/ws/hub.js";
import { createScheduler } from "../../src/systems/scheduler.js";
import actExtraB from "../../src/systems/activities/act-extra-b.js";
import { toNum } from "../../src/systems/ext-helpers.js";
import { ensureCore, addCurrency, getCurrency, bagCount } from "../../src/systems/core/state.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(process.env.XK_ROOT || path.resolve(__dirname, "../../../.."));
const PROTO_PATH = path.join(PROJECT_ROOT, "_meta/xkpro.decoded.json");

const EXPECTED_IDS = [
  // xkbstpctrl.ts (9)
  18001, 18002, 18003, 18004, 18005, 18006, 18007, 18008, 18009,
  // dtlsctrl.ts (16)
  32001, 32003, 32004, 32007, 32010, 32012, 32013, 32015,
  32016, 32017, 32018, 32019, 32020, 32021, 32022, 32023,
  // xkwjmjctrl.ts (16)
  32401, 32402, 32403, 32406, 32407, 32408, 32409, 32411,
  32412, 32415, 32416, 32417, 32418, 32419, 32420, 32421,
  // 235xx missing (7)
  23510, 23511, 23512, 23513, 23520, 23521, 23550,
];

const PARTIAL_IDS = new Set([23511, 23512, 23513]);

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
  const hub = createSessionHub({ protocol, store, log });
  const scheduler = createScheduler({ log, ctx: { store, config, protocol, hub } });
  const dispatch = createDispatcher({ protocol, store, config, hub, scheduler, log });
  return { logs, log, store, hub, scheduler, dispatch };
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

test("systems/activities/act-extra-b: 48 protocols registration, round-trip, stateful flows, persistence", async (t) => {
  const protocol = loadProtocol(PROTO_PATH);
  const config = await loadConfigs(PROJECT_ROOT);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xk-act-extra-b-"));
  t.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  const { log, store, hub, scheduler, dispatch } = makeHarness(dataDir, protocol, config);
  const count = await actExtraB.register(dispatch, { protocol, store, config, hub, scheduler, log });

  await t.test("registration count, path, and honest status distribution", () => {
    assert.equal(count, 48);
    assert.equal(dispatch.handlers.size, 48);
    let impl = 0;
    let partial = 0;
    for (const id of EXPECTED_IDS) {
      assert.ok(dispatch.handlers.has(id), `missing handler ${id}`);
      const meta = dispatch.metas.get(id);
      assert.equal(meta.path, "systems/activities/act-extra-b.js", `wrong path for ${id}`);
      if (PARTIAL_IDS.has(id)) {
        assert.equal(meta.status, "partial", `expected partial for ${id}`);
        partial++;
      } else {
        assert.equal(meta.status, "implemented", `expected implemented for ${id}`);
        impl++;
      }
    }
    assert.equal(impl, 45);
    assert.equal(partial, 3);
    assert.ok(scheduler.listJobs().includes("act-extra-b:dtls-reset"));
    assert.ok(scheduler.listJobs().includes("act-extra-b:wjmj-reset"));
    assert.ok(scheduler.listJobs().includes("act-extra-b:bstp-reset"));
  });

  await t.test("full 48-ID C->S and S->C codec round-trip with zero handler errors", async () => {
    const acc = store.getOrCreateAccount("extra-b-rt", { channel: "local" });
    const player = store.createPlayer("extra-b-rt", { name: "RT测试", sex: 1 });
    const rt = makeSession(protocol, acc, player);
    for (const id of EXPECTED_IDS) {
      const sample = makeSampleCs(protocol.c1tos2.get(id));
      const { decoded } = await rt.call(dispatch, id, sample);
      assert.equal(typeof decoded, "object", `id ${id} decoded must be object`);
    }
    for (const [id, st] of dispatch.stats) {
      assert.equal(st.errors, 0, `handler ${id} had ${st.errors} errors`);
    }
  });

  const mainAcc = store.getOrCreateAccount("extra-b-main", { channel: "local" });
  const mainPlayer = store.createPlayer("extra-b-main", { name: "主测玩家", sex: 1 });
  const { core } = ensureCore(mainPlayer, config);
  mainPlayer.level = 60;
  core.serverId = 7;
  core.f2c = 150000;
  addCurrency(core, "g2o3ld", 5000);
  store.savePlayer(mainPlayer);
  const s1 = makeSession(protocol, mainAcc, mainPlayer);

  await t.test("xkbstpctrl (18001..18009): game lifecycle, prop buy/use, rewards, rank, sweep", async () => {
    const info0 = (await s1.call(dispatch, 18001)).decoded;
    assert.equal(info0.week_sign, 0);
    assert.equal(info0.daily_hurt, 0);

    // sweep rejected before completing a game this week
    assert.equal((await s1.call(dispatch, 18009)).decoded.code, 0);

    // start game -> checkpoint -> stale/negative gid rejected -> settle -> duplicate lower settle ignored
    assert.equal((await s1.call(dispatch, 18002)).decoded.code, 1);
    const info1 = (await s1.call(dispatch, 18001)).decoded;
    assert.equal(info1.state, 1);
    assert.ok(info1.gid > info0.gid);

    assert.equal((await s1.call(dispatch, 18004, { data: JSON.stringify({ gid: info1.gid, hurt: 350000 }) })).decoded.code, 1);
    assert.equal((await s1.call(dispatch, 18004, { data: JSON.stringify({ gid: -1, hurt: 999 }) })).decoded.code, 0);
    assert.equal((await s1.call(dispatch, 18003, { data: JSON.stringify({ gid: info1.gid + 99, hurt: 999 }) })).decoded.code, 0);
    assert.equal((await s1.call(dispatch, 18003, { data: JSON.stringify({ gid: info1.gid, hurt: 620000 }) })).decoded.code, 1);
    assert.equal((await s1.call(dispatch, 18003, { data: JSON.stringify({ gid: info1.gid, hurt: 100 }) })).decoded.code, 1);

    const info2 = (await s1.call(dispatch, 18001)).decoded;
    assert.equal(info2.state, 0);
    assert.equal(info2.hurt, 620000);
    assert.equal(info2.daily_hurt, 620000);
    assert.equal(info2.his_hurt, 620000);
    assert.equal(info2.week_sign, 1);
    assert.equal(info2.my_rank, 1);

    // rank list includes player with real core.serverId
    const rank = (await s1.call(dispatch, 18006)).decoded;
    assert.equal(rank.pos, 1);
    assert.equal(rank.hurt, 620000);
    assert.ok(rank.rank_list.length >= 1);
    assert.equal(rank.rank_list[0].server_id, 7);

    // claim stage 1 (300k) ok, duplicate rejected, stage 3 (900k) rejected
    const beforeItem = bagCount(core, 30431001);
    const r1 = (await s1.call(dispatch, 18007, { id: 1 })).decoded;
    assert.equal(r1.code, 1);
    assert.equal(bagCount(core, 30431001), beforeItem + 5);
    assert.equal((await s1.call(dispatch, 18007, { id: 1 })).decoded.code, 0);
    assert.equal((await s1.call(dispatch, 18007, { id: 3 })).decoded.code, 0);

    // sweep pushes daily_hurt up to maxStageHurt (1,500,000), allowing stage 3
    assert.equal((await s1.call(dispatch, 18009)).decoded.code, 1);
    assert.equal((await s1.call(dispatch, 18009)).decoded.code, 0); // already max
    assert.equal((await s1.call(dispatch, 18007, { id: 3 })).decoded.code, 1);

    // buy limit boundary rejected; buy 2 props (120110104 costs 50 diamonds each) and use 1
    assert.equal((await s1.call(dispatch, 18008, { base_id: 120110104, num: 99 })).decoded.code, 0);
    const diamondBefore = getCurrency(core, "g2o3ld");
    const buy = (await s1.call(dispatch, 18008, { base_id: 120110104, num: 2 })).decoded;
    assert.equal(buy.code, 1);
    assert.equal(getCurrency(core, "g2o3ld"), diamondBefore - 100);
    assert.equal(bagCount(core, 120110104), 2);
    const use = (await s1.call(dispatch, 18005, { base_id: 120110104 })).decoded;
    assert.equal(use.code, 1);
    assert.equal(bagCount(core, 120110104), 1);
    assert.equal(use.use_info.find((x) => x.base_id === 120110104)?.num, 1);
  });

  await t.test("dtlsctrl (32001..32023): ladder, hero pos_list, 32002 push, def log unread, revenge, sweep", async () => {
    // initial rank and top 3
    const r0 = (await s1.call(dispatch, 32020)).decoded.rank;
    assert.ok(r0 > 100, `expected starting rank near 5000, got ${r0}`);
    assert.equal((await s1.call(dispatch, 32022)).decoded.old_rank, r0);
    const top = (await s1.call(dispatch, 32017)).decoded;
    assert.equal(top.list.length, 3);

    // own lineup exposes real hero from core.heroes.list and real server_id
    const selfLine = (await s1.call(dispatch, 32004, { id: mainPlayer.id, rank: r0, type: 1 })).decoded;
    assert.equal(selfLine.code, 1);
    assert.equal(selfLine.server_id, 7);
    assert.ok(selfLine.pos_list.length >= 1, "expected real heroes in 32004 pos_list");

    // top-10 challenge & sweep forbidden from rank > 30
    assert.equal((await s1.call(dispatch, 32016, { id: "0~0", rank: 1 })).decoded.code, 0);
    assert.equal((await s1.call(dispatch, 32001, { id: "0~0", rank: 1 })).decoded.code, 0);
    assert.equal((await s1.call(dispatch, 32023, { id: "0~0", rank: 1, times: 1 })).decoded.code, 0);

    // refresh costs 50 diamonds
    const dBefore = getCurrency(core, "g2o3ld");
    const ref = (await s1.call(dispatch, 32003)).decoded;
    assert.equal(ref.code, 1);
    assert.ok(ref.enemy_list.length >= 4);
    assert.equal(getCurrency(core, "g2o3ld"), dBefore - 50);

    const target = ref.enemy_list[ref.enemy_list.length - 1];
    const line = (await s1.call(dispatch, 32004, { id: target.id, rank: target.rank, type: 1 })).decoded;
    assert.equal(line.code, 1);
    assert.ok(toNum(line.fc) > 0);

    // buy 2 tickets (2 * 50 diamonds)
    const ticketBefore = bagCount(core, 20120103);
    const buy = (await s1.call(dispatch, 32007, { times: 2 })).decoded;
    assert.equal(buy.code, 1);
    assert.equal(buy.buy_times, 2);
    assert.equal(bagCount(core, 20120103), ticketBefore + 2);

    // pre-check & challenge weaker robot -> wins, swaps rank, emits 32002 push with heroes & p_stat
    assert.equal((await s1.call(dispatch, 32016, { id: target.id, rank: target.rank })).decoded.code, 1);
    const tBeforeFight = bagCount(core, 20120103);
    const fightRes = await s1.call(dispatch, 32001, { id: target.id, rank: target.rank });
    assert.equal(fightRes.decoded.code, 1);
    assert.equal(bagCount(core, 20120103), tBeforeFight - 1);
    const push32002 = fightRes.pushes.find((p) => p.id === 32002);
    assert.ok(push32002, "expected 32002 push");
    assert.equal(push32002.decoded.result, 1);
    assert.ok(push32002.decoded.objects[0].h2e3ros.length >= 1, "expected attacker heroes in 32002");
    assert.ok(push32002.decoded.p_stat.length >= 1, "expected p_stat entries in 32002");
    const rAfter = (await s1.call(dispatch, 32021)).decoded;
    assert.equal(rAfter.rank, target.rank);
    assert.equal(rAfter.old_rank, target.rank);

    // logs exist
    const log1 = (await s1.call(dispatch, 32010, { type: 1 })).decoded;
    assert.ok(log1.log_list.length >= 1);

    // two-player live hub notification (32011 unread indicator), real defender heroes, and revenge flow
    const p2Acc = store.getOrCreateAccount("extra-b-p2", { channel: "local" });
    const p2 = store.createPlayer("extra-b-p2", { name: "挑战者2", sex: 2 });
    const { core: c2 } = ensureCore(p2, config);
    c2.f2c = 250000;
    store.savePlayer(p2);
    const s2 = makeSession(protocol, p2Acc, p2);
    hub.attach(s1.session);
    hub.attach(s2.session);
    await s2.call(dispatch, 32020); // register p2 into ladder
    s1.sent.length = 0;
    const atkRes = await s2.call(dispatch, 32001, { id: mainPlayer.id, rank: rAfter.rank });
    assert.equal(atkRes.decoded.code, 1);
    const atkPush32002 = atkRes.pushes.find((p) => p.id === 32002);
    assert.ok(atkPush32002, "expected 32002 push for p2");
    assert.equal(atkPush32002.decoded.objects[1].h2e3ros[0].m2t3ype, 0, "expected real defender hero unit (not monster)");
    assert.notEqual(toNum(atkPush32002.decoded.replay_id, 0), toNum(push32002.decoded.replay_id, 0), "expected distinct replay IDs");
    assert.ok(s1.sent.some((m) => m.id === 32011 && m.decoded.code === 1), "expected live 32011 defense-log push to online defender s1");

    const defLogs = (await s1.call(dispatch, 32010, { type: 2 })).decoded.log_list;
    assert.ok(defLogs.length >= 1, "expected defense log on player 1");
    assert.equal(mainPlayer.state.activities.extraB.dtls.is_def_log, 1, "expected unread def log flag");
    const rec = defLogs[0];
    assert.equal((await s1.call(dispatch, 32012)).decoded.code, 1);
    assert.equal(mainPlayer.state.activities.extraB.dtls.is_def_log, 0, "expected cleared def log flag");
    assert.equal((await s1.call(dispatch, 32013, { id: rec.id })).decoded.code, 1);
    // mismatched target id rejected
    assert.equal((await s1.call(dispatch, 32015, { id: 999999, record_id: rec.record_id })).decoded.code, 0);
    s2.sent.length = 0;
    const revRes = await s1.call(dispatch, 32015, { id: rec.id, record_id: rec.record_id });
    assert.equal(revRes.decoded.code, 1);
    assert.ok(revRes.pushes.some((p) => p.id === 32002));
    assert.ok(s2.sent.some((m) => m.id === 32011 && m.decoded.code === 1), "expected live 32011 defense-log push to online defender s2 on revenge");
    hub.detach(s1.session);
    hub.detach(s2.session);
    // second revenge rejected (idempotent)
    assert.equal((await s1.call(dispatch, 32015, { id: rec.id, record_id: rec.record_id })).decoded.code, 0);

    // claim milestone rewards (num=0) grants arena_guard_coin (27), second claim fails
    const coinBefore = getCurrency(core, "a2r3ena_guard_coin");
    const mRes = (await s1.call(dispatch, 32019, { num: 0 })).decoded;
    assert.equal(mRes.code, 1);
    assert.ok(mRes.award_list.length >= 1);
    assert.ok(getCurrency(core, "a2r3ena_guard_coin") > coinBefore);
    assert.equal((await s1.call(dispatch, 32019, { num: 0 })).decoded.code, 0);

    // skip rejected before 10 battles; sweep succeeds and grants rewards
    assert.equal((await s1.call(dispatch, 32018, { is_skip: 1 })).decoded.code, 0);
    await s1.call(dispatch, 32007, { times: 8 });
    assert.equal((await s1.call(dispatch, 32023, { id: target.id, rank: 4999, times: 5 })).decoded.code, 1);
    assert.equal((await s1.call(dispatch, 32023, { id: target.id, rank: 4999, times: 5 })).decoded.code, 1);
    assert.equal((await s1.call(dispatch, 32018, { is_skip: 1 })).decoded.code, 1);
  });

  await t.test("xkwjmjctrl (32401..32421): run loop, hp_list, exact event_id, 32410 push, energy cap, sweep", async () => {
    const m0 = (await s1.call(dispatch, 32401)).decoded;
    assert.equal(m0.stage, 10001);
    assert.equal(m0.energy, 80);

    // hp_list exposes real heroes from core.heroes.list
    const hpRes = (await s1.call(dispatch, 32416)).decoded;
    assert.ok(hpRes.hp_list.length >= 1, "expected real heroes in 32416 hp_list");
    assert.equal(hpRes.hp_list[0].hp, 10000);

    // enter stage 10001
    assert.equal((await s1.call(dispatch, 32402, { stage: 10001 })).decoded.code, 1);
    assert.equal((await s1.call(dispatch, 32401)).decoded.energy, 70);

    const l1 = (await s1.call(dispatch, 32403)).decoded;
    assert.equal(l1.stage, 10001);
    assert.equal(l1.layer, 1);
    assert.equal(l1.event_list.length, 1);
    const evt1 = l1.event_list[0];

    // cannot explore while active event unfinished; bogus event_id rejected
    assert.equal((await s1.call(dispatch, 32406)).decoded.code, 0);
    assert.equal((await s1.call(dispatch, 32409, { event_id: evt1.id + 99, ext_arg: 0 })).decoded.code, 0);

    // finish layer 1 battle -> emits 32410 push with heroes, p_stat, and awards
    const b1 = await s1.call(dispatch, 32409, { event_id: evt1.id, ext_arg: 0 });
    assert.equal(b1.decoded.code, 1);
    const push32410 = b1.pushes.find((p) => p.id === 32410);
    assert.ok(push32410 && push32410.decoded.result === 1);
    const wjmjReplayId = toNum(push32410.decoded.replay_id, 0);
    assert.ok(wjmjReplayId > 0 && wjmjReplayId <= 0xffffffff, "expected uint32-safe replay_id in 32410");
    assert.ok(push32410.decoded.objects[0].h2e3ros.length >= 1, "expected attacker heroes in 32410");
    assert.ok(push32410.decoded.p_stat.length >= 1, "expected p_stat in 32410");
    assert.ok(push32410.decoded.award.length >= 1, "expected award in 32410");
    assert.ok((await s1.call(dispatch, 32403)).decoded.coin > 0);

    // explore -> pick card event (cfg_id 6) -> finish -> pick buff
    const sel = (await s1.call(dispatch, 32406)).decoded;
    assert.equal(sel.code, 1);
    assert.ok(sel.select_list.length >= 2);
    const cardOpt = sel.select_list.find((o) => o.id === 6) || sel.select_list[0];
    assert.equal((await s1.call(dispatch, 32407, { id: cardOpt.id, child_id: cardOpt.child_id })).decoded.code, 1);
    const l2 = (await s1.call(dispatch, 32403)).decoded;
    assert.equal(l2.layer, 2);
    await s1.call(dispatch, 32409, { event_id: l2.event_list[0].id, ext_arg: 0 });
    const l2After = (await s1.call(dispatch, 32403)).decoded;
    if (l2After.select_buff.length > 0) {
      const bId = l2After.select_buff[0].buff_id;
      assert.equal((await s1.call(dispatch, 32408, { id: l2After.event_list[0].id, buff_id: bId })).decoded.code, 1);
      assert.equal((await s1.call(dispatch, 32403)).decoded.buffs.length, 1);
    }

    // buy shop buff with run coin (seed enough coin via state)
    mainPlayer.state.activities.extraB.wjmj.coin = 500;
    store.savePlayer(mainPlayer);
    const shop = (await s1.call(dispatch, 32417)).decoded;
    assert.ok(shop.buff_list.length >= 1);
    const slot = shop.buff_list[0];
    assert.equal((await s1.call(dispatch, 32418, { pos: slot.pos })).decoded.code, 1);
    assert.equal((await s1.call(dispatch, 32418, { pos: slot.pos })).decoded.code, 0); // already bought

    // buy energy requesting more than missing cap only charges for actual missing (10 * 5 = 50 diamonds)
    const dBefore = getCurrency(core, "g2o3ld");
    assert.equal((await s1.call(dispatch, 32411, { num: 30 })).decoded.code, 1);
    assert.equal(getCurrency(core, "g2o3ld"), dBefore - 50);
    assert.equal((await s1.call(dispatch, 32401)).decoded.energy, 80);

    // auxiliary endpoints
    const logList = (await s1.call(dispatch, 32412)).decoded.list;
    assert.ok(logList.length >= 1);
    assert.ok(logList.some((x) => x.key === 7), "expected battle win log key 7");
    assert.equal((await s1.call(dispatch, 32421)).decoded.de_buff_num, 0);

    // exit run -> simulate stage 10001 milestone cleared -> claim box reward -> sweep
    assert.equal((await s1.call(dispatch, 32415)).decoded.code, 1);
    mainPlayer.state.activities.extraB.wjmj.stage_map["10001"] = { pass_status: 2, award_ids: [] };
    mainPlayer.state.activities.extraB.wjmj.last_max_stage = 10001;
    store.savePlayer(mainPlayer);

    const boxBefore = bagCount(core, 37400000);
    assert.equal((await s1.call(dispatch, 32419, { stage_id: 10001 })).decoded.code, 1);
    assert.equal(bagCount(core, 37400000), boxBefore + 10);
    assert.equal((await s1.call(dispatch, 32419, { stage_id: 10001 })).decoded.code, 0); // idempotent

    const rapidBefore = bagCount(core, 3300001);
    assert.equal((await s1.call(dispatch, 32420)).decoded.code, 1);
    assert.equal(bagCount(core, 3300001), rapidBefore + 10);
    assert.equal((await s1.call(dispatch, 32401)).decoded.energy, 70);
  });

  await t.test("scheduler daily/season reset jobs (dtls, wjmj, bstp)", async () => {
    const bstpBackup = structuredClone(mainPlayer.state.activities.extraB.bstp);
    const wjmjBackup = structuredClone(mainPlayer.state.activities.extraB.wjmj);
    const dtlsBackup = structuredClone(mainPlayer.state.activities.extraB.dtls);
    hub.attach(s1.session);
    const guardCoinBefore = getCurrency(core, "a2r3ena_guard_coin");
    const futureMs = Date.now() + 8 * 86400 * 1000;
    await scheduler.runTick(futureMs);
    const guardCoinAfter = getCurrency(core, "a2r3ena_guard_coin");
    assert.ok(guardCoinAfter > guardCoinBefore, "expected dtls daily + season rank awards granted via scheduler");
    // Re-running tick on same day/week must not double-grant
    await scheduler.runTick(futureMs + 60_000);
    assert.equal(getCurrency(core, "a2r3ena_guard_coin"), guardCoinAfter);
    // bstp weekly sign reset and wjmj buy_times reset
    assert.equal(mainPlayer.state.activities.extraB.bstp.week_sign, 0);
    assert.equal(mainPlayer.state.activities.extraB.wjmj.buy_times, 0);
    // Restore current-day/week snapshots expected by restart persistence test
    mainPlayer.state.activities.extraB.bstp = bstpBackup;
    mainPlayer.state.activities.extraB.wjmj = wjmjBackup;
    mainPlayer.state.activities.extraB.dtls = dtlsBackup;
    hub.detach(s1.session);
    store.savePlayer(mainPlayer);
  });

  await t.test("235xx missing (23510..23513, 23520, 23521, 23550): lmtcz chain, pool lottery, rank, ack", async () => {
    // 23520 / 23521 unknown activity
    assert.equal((await s1.call(dispatch, 23520, { activity_id: 999999 })).decoded.list.length, 0);
    assert.equal((await s1.call(dispatch, 23521, { activity_id: 999999, id: 1 })).decoded.code, 0);

    // 23520 / 23521 real yy_acc_gift_cfg activity 10000500
    const l0 = (await s1.call(dispatch, 23520, { activity_id: 10000500 })).decoded;
    assert.equal(l0.list.length, 10);
    assert.equal(l0.list[0].type, 2); // free
    assert.equal(l0.list[0].status, 1); // claimable
    assert.equal(l0.list[1].type, 1); // paid 134001
    assert.equal(l0.list[1].status, 0); // locked

    // locked tier 3 rejected
    assert.equal((await s1.call(dispatch, 23521, { activity_id: 10000500, id: 3 })).decoded.code, 0);

    // claim tier 1 free -> grants {1,60},{20210100,1}
    const gBefore1 = getCurrency(core, "g2o3ld");
    const tBefore1 = bagCount(core, 20210100);
    assert.equal((await s1.call(dispatch, 23521, { activity_id: 10000500, id: 1 })).decoded.code, 1);
    assert.equal(getCurrency(core, "g2o3ld"), gBefore1 + 60);
    assert.equal(bagCount(core, 20210100), tBefore1 + 1);
    assert.equal((await s1.call(dispatch, 23521, { activity_id: 10000500, id: 1 })).decoded.code, 0); // idempotent

    // tier 2 paid unlocked but unpaid -> rejected via 23521
    assert.equal((await s1.call(dispatch, 23520, { activity_id: 10000500 })).decoded.list[1].status, 1);
    assert.equal((await s1.call(dispatch, 23521, { activity_id: 10000500, id: 2 })).decoded.code, 0);

    // simulate purchase of 134001 in economy.recharge.purchased -> 23520 syncs & grants ONCE
    if (!mainPlayer.state.economy) mainPlayer.state.economy = {};
    if (!mainPlayer.state.economy.recharge) mainPlayer.state.economy.recharge = { purchased: {} };
    mainPlayer.state.economy.recharge.purchased["134001"] = 1;
    store.savePlayer(mainPlayer);
    const gBefore2 = getCurrency(core, "g2o3ld");
    const tBefore2 = bagCount(core, 20210100);
    const lAfterPay = (await s1.call(dispatch, 23520, { activity_id: 10000500 })).decoded;
    assert.equal(lAfterPay.list[1].status, 2);
    assert.equal(lAfterPay.list[2].status, 1);
    assert.equal(getCurrency(core, "g2o3ld"), gBefore2 + 120);
    assert.equal(bagCount(core, 20210100), tBefore2 + 10);
    // calling 23520 again does NOT double-grant
    await s1.call(dispatch, 23520, { activity_id: 10000500 });
    assert.equal(getCurrency(core, "g2o3ld"), gBefore2 + 120);
    assert.equal(bagCount(core, 20210100), tBefore2 + 10);
    // claim tier 3 free
    assert.equal((await s1.call(dispatch, 23521, { activity_id: 10000500, id: 3 })).decoded.code, 1);

    // template fallback for sheet[2] activity 10010500
    assert.equal((await s1.call(dispatch, 23520, { activity_id: 10010500 })).decoded.list.length, 10);

    // 23511 config-matched cost for 10011190 (yy_without_turn_cfg)
    const pCfg = (await s1.call(dispatch, 23511, { activity_id: 10011190 })).decoded;
    assert.equal(pCfg.one_loss[0]?.base_id, 20210800);
    assert.equal(pCfg.ten_loss[0]?.num, 10);

    // 23511..23513 & 23510 default diamond pool lifecycle on 990001
    const p0 = (await s1.call(dispatch, 23511, { activity_id: 990001 })).decoded;
    assert.equal(p0.pool.length, 8);
    assert.equal(p0.one_loss[0]?.base_id, 1);
    assert.equal((await s1.call(dispatch, 23512, { activity_id: 990001, type: 9 })).decoded.code, 0);
    assert.equal((await s1.call(dispatch, 23513, { activity_id: 990001, task_id: 1 })).decoded.code, 0);

    const dDraw0 = getCurrency(core, "g2o3ld");
    const draw1 = (await s1.call(dispatch, 23512, { activity_id: 990001, type: 1 })).decoded;
    assert.equal(draw1.code, 1);
    assert.equal(draw1.times, 1);
    assert.ok(draw1.reward.length >= 1);
    const draw1Gold = draw1.reward.filter((r) => r.base_id === 1).reduce((s, r) => s + r.num, 0);
    assert.equal(getCurrency(core, "g2o3ld"), dDraw0 - 50 + draw1Gold);

    const draw10 = (await s1.call(dispatch, 23512, { activity_id: 990001, type: 2 })).decoded;
    assert.equal(draw10.code, 1);
    assert.equal(draw10.times, 11);
    assert.ok(draw10.reward.length >= 1);
    const draw10Gold = draw10.reward.filter((r) => r.base_id === 1).reduce((s, r) => s + r.num, 0);
    assert.equal(getCurrency(core, "g2o3ld"), dDraw0 - 500 + draw1Gold + draw10Gold);

    // tasks 1, 2, 3 claimable & idempotent
    assert.equal((await s1.call(dispatch, 23513, { activity_id: 990001, task_id: 1 })).decoded.code, 1);
    assert.equal((await s1.call(dispatch, 23513, { activity_id: 990001, task_id: 1 })).decoded.code, 0);
    assert.equal((await s1.call(dispatch, 23513, { activity_id: 990001, task_id: 3 })).decoded.code, 1);

    // 23510 leaderboard reflects draw count
    const rk = (await s1.call(dispatch, 23510, { activity_id: 990001 })).decoded;
    assert.equal(rk.self_rank, 1);
    assert.equal(toNum(rk.self_val), 11);
    assert.equal(rk.list[0].server_id, 7);

    // 23550 ack echoes and persists
    const ack = (await s1.call(dispatch, 23550, { activity_id: 990001 })).decoded;
    assert.equal(ack.activity_id, 990001);
    assert.ok(mainPlayer.state.activities.extraB.actAck["990001"] > 0);
  });

  await t.test("restart persistence via fresh store + dispatcher", async () => {
    const h2 = makeHarness(dataDir, protocol, config);
    await actExtraB.register(h2.dispatch, { protocol, store: h2.store, config, log: h2.log });
    const acc2 = h2.store.getAccount("extra-b-main");
    const player2 = h2.store.getPlayer(mainPlayer.id);
    assert.ok(acc2 && player2);
    const sReload = makeSession(protocol, acc2, player2);

    const bstpInfo = (await sReload.call(h2.dispatch, 18001)).decoded;
    assert.equal(bstpInfo.his_hurt, 1500000);
    assert.equal(bstpInfo.week_sign, 1);
    assert.equal(bstpInfo.my_rank, 1);

    const dtlsInfo = (await sReload.call(h2.dispatch, 32021)).decoded;
    assert.ok(dtlsInfo.old_rank < 5000);
    const dtlsLogs = (await sReload.call(h2.dispatch, 32010, { type: 1 })).decoded;
    assert.ok(dtlsLogs.log_list.length >= 1);

    const wjmjInfo = (await sReload.call(h2.dispatch, 32401)).decoded;
    assert.equal(wjmjInfo.last_max_stage, 10001);
    assert.equal(wjmjInfo.energy, 70);

    const lmtcz = (await sReload.call(h2.dispatch, 23520, { activity_id: 10000500 })).decoded;
    assert.equal(lmtcz.list[0].status, 2);
    assert.equal(lmtcz.list[1].status, 2);
    assert.equal(lmtcz.list[2].status, 2);
    assert.equal(lmtcz.list[3].status, 1);

    const poolAfter = (await sReload.call(h2.dispatch, 23511, { activity_id: 990001 })).decoded;
    assert.equal(poolAfter.times, 11);
    assert.equal(poolAfter.task_list.find((x) => x.task_id === 1)?.done, 2);
    assert.equal(poolAfter.task_list.find((x) => x.task_id === 3)?.done, 2);

    const rkReload = (await sReload.call(h2.dispatch, 23510, { activity_id: 990001 })).decoded;
    assert.equal(rkReload.self_rank, 1);
    assert.equal(toNum(rkReload.self_val), 11);
    assert.ok(player2.state.activities.extraB.actAck["990001"] > 0);
  });
});
