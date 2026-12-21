// systems/gm 真实测试：真实 codec + 真实 config + 临时 dataDir 的真实 store
// 运行：cd private-server && node --test --test-concurrency=1 test/systems/gm-commands.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadProtocol, encodeFields, decodeFields } from "../../src/codec/index.js";
import { loadConfigs } from "../../src/config/index.js";
import { createStore } from "../../src/storage/index.js";
import { ensureCore, bagCount, itemConfig } from "../../src/systems/core/state.js";
import { claimMail } from "../../src/systems/core/mail.js";
import { ARCH_STATE, ensureCityState, tables as cityTables, levelRow } from "../../src/systems/core/city-logic.js";
import { ensureMainlineState } from "../../src/systems/battle/mainline.js";
import {
  GM_BOT_ID,
  GM_BOT_NAME,
  GM_BOT_LEVEL,
  GM_BOT_FC,
  GM_BOT_OFFICER,
  isGmBot,
  buildGmShow,
  buildGmBotInfo,
  sanitizeReply,
  isGmAllowedFor,
  executeGmCommand,
} from "../../src/systems/gm/index.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const projectRoot = path.resolve(__dirname, "../../..");
const gameRoot = path.resolve(process.env.XK_ROOT || path.resolve(projectRoot, ".."));

function normalizeForCodec(fields, obj) {
  const out = {};
  for (const f of fields || []) {
    const v = obj?.[f.name];
    if (v === undefined || v === null) {
      if (f.type === "array") out[f.name] = [];
      else if (f.type === "int64") out[f.name] = "0~0";
      else if (f.type === "string") out[f.name] = "";
      else out[f.name] = 0;
      continue;
    }
    if (f.type === "array") {
      out[f.name] = Array.isArray(v) ? v.map((it) => normalizeForCodec(f.fields || [], it || {})) : [];
    } else if (f.type === "int64") {
      if (typeof v === "string" && v.includes("~")) out[f.name] = v;
      else {
        const n = Number(v || 0);
        const lo = n >= 0 ? n % 4294967296 : (n >>> 0);
        const hi = Math.trunc(n / 4294967296);
        out[f.name] = `${hi}~${lo}`;
      }
    } else {
      out[f.name] = v;
    }
  }
  return out;
}

function assertEncodable(protocol, id, data) {
  const fields = protocol.s1toc2.get(id);
  assert.ok(fields, `push protocol ${id} has no s1toc2 schema`);
  const normalized = normalizeForCodec(fields, data);
  const bytes = encodeFields(fields, normalized);
  const decoded = decodeFields(fields, bytes);
  assert.ok(decoded && typeof decoded === "object", `push ${id} decoded cleanly`);
  return decoded;
}

function assertSafeChatText(text) {
  assert.equal(text.includes("<"), false, `reply must not contain raw '<': ${text}`);
  assert.equal(text.includes(">"), false, `reply must not contain raw '>': ${text}`);
  assert.equal(/shareVs&/i.test(text), false, `reply must not contain 'shareVs&': ${text}`);
  assert.equal(/#(1[0-3]\d|14[0-5])#/.test(text), false, `reply must not contain emoji tag: ${text}`);
}

test("systems/gm: contract, constants, isGmBot, buildGmShow, buildGmBotInfo, sanitizeReply", async () => {
  const protocol = loadProtocol(path.join(gameRoot, "_meta", "xkpro.decoded.json"));
  const config = await loadConfigs(gameRoot);

  assert.equal(GM_BOT_ID, 999999);
  assert.equal(GM_BOT_NAME, "OpenPixelCityServer");
  assert.equal(GM_BOT_LEVEL, 999);
  assert.equal(GM_BOT_FC, 99999999);
  assert.equal(GM_BOT_OFFICER, 1);

  // isGmBot 多种输入
  assert.equal(isGmBot(999999), true);
  assert.equal(isGmBot(999999n), true);
  assert.equal(isGmBot("999999"), true);
  assert.equal(isGmBot(" 999999 "), true);
  assert.equal(isGmBot("0~999999"), true);
  assert.equal(isGmBot("0~ 999999"), true);
  assert.equal(isGmBot(999998), false);
  assert.equal(isGmBot(100000), false);
  assert.equal(isGmBot("1~999999"), false);
  assert.equal(isGmBot("0~999998"), false);
  assert.equal(isGmBot("999999abc"), false);
  assert.equal(isGmBot(""), false);
  assert.equal(isGmBot(null), false);
  assert.equal(isGmBot(undefined), false);
  assert.equal(isGmBot({}), false);
  assert.equal(isGmBot(NaN), false);
  assert.equal(isGmBot(999999.5), false);

  // buildGmShow 校验真实 s4h5ow_cfg
  const showCfg = config.get("s4h5ow_cfg");
  const show = buildGmShow(config);
  assert.ok(Array.isArray(show) && show.length === 6);
  const byKey = new Map(show.map((e) => [e.k2e3y, e.v2a3l]));
  assert.ok(showCfg["2"][byKey.get(1)], `bubble ${byKey.get(1)} must exist in s4h5ow_cfg[2]`);
  assert.ok(showCfg["3"][byKey.get(2)], `model ${byKey.get(2)} must exist in s4h5ow_cfg[3]`);
  assert.ok(showCfg["4"][byKey.get(3)], `head ${byKey.get(3)} must exist in s4h5ow_cfg[4]`);
  assert.ok(showCfg["5"][byKey.get(4)], `frame ${byKey.get(4)} must exist in s4h5ow_cfg[5]`);
  assert.equal(byKey.get(5), "0");
  assert.equal(byKey.get(6), "0");

  // 无 config 兜底也合法
  const fallbackShow = buildGmShow(undefined);
  assert.ok(showCfg["4"][fallbackShow.find((e) => e.k2e3y === 3).v2a3l]);

  // buildGmBotInfo 契约与真实 o4f5ficer_cfg + 15000 编解码
  const now = 1760000000;
  const info = buildGmBotInfo(now, config);
  assert.equal(info.p2l3ayer_id, 999999);
  assert.equal(info.n2a3me, "OpenPixelCityServer");
  assert.equal(info.g2u3ild_name, "系统");
  assert.equal(info.p2l3atform, "local");
  assert.equal(info.z2o3ne_id, 1);
  assert.equal(info.s2e3x, 1);
  assert.equal(info.l2e3vel, 999);
  assert.equal(info.t2o3tal_fc, 99999999);
  assert.equal(info.i2s3_online, 1);
  assert.equal(info.l2a3st_login_sec, now);
  assert.equal(info.o2f3ficer, 1);
  assert.ok(config.get("o4f5ficer_cfg")["1"][String(info.o2f3ficer)]?.i2c3on);
  assertEncodable(protocol, 15000, { l2i3st: [{ ...info, t2y3pe: 0 }] });

  // sanitizeReply
  const clean = sanitizeReply("a<b>c shareVs&foo #101# #145# #999#");
  assertSafeChatText(clean);
  assert.ok(clean.includes("#999#"));
});

test("systems/gm: all commands, prefixes, validation, pushes, and persistence", async (t) => {
  const protocol = loadProtocol(path.join(gameRoot, "_meta", "xkpro.decoded.json"));
  const config = await loadConfigs(gameRoot);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xkc-gm-"));
  t.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  const store = createStore({ dataDir });
  store.getOrCreateAccount("u-gm-1", { channel: "local" });
  store.getOrCreateAccount("u-gm-2", { channel: "local" });
  const player = store.createPlayer("u-gm-1", { name: "GM测试员", sex: 1 });
  const other = store.createPlayer("u-gm-2", { name: "其他玩家", sex: 1 });
  ensureCore(player, config);
  ensureCore(other, config);
  store.savePlayer(player);
  store.savePlayer(other);

  function makeCtx(pl = player, extra = {}) {
    const sent = [];
    const ctx = {
      player: pl,
      store,
      config,
      proto: protocol,
      serverNow: 1766304000, // 2025-12-21 08:00:00 UTC = 2025-12-21 16:00:00 UTC+8 (Sunday)
      send(id, data) {
        assertEncodable(protocol, id, data);
        sent.push({ id, data });
        return true;
      },
      ...extra,
    };
    return { ctx, sent };
  }

  function run(rawMsg, opts = { push: true }, pl = player, extra = {}) {
    const { ctx, sent } = makeCtx(pl, extra);
    const res = executeGmCommand(ctx, rawMsg, opts);
    assert.equal(res.handled, true);
    assertSafeChatText(res.reply);
    for (const p of res.pushes) {
      assertEncodable(protocol, p.id, p.data);
    }
    return { res, sent };
  }

  // 无 player 时查询可用、写操作安全拒绝
  {
    const h = executeGmCommand({ config, store, serverNow: 1766304000 }, "help");
    assert.equal(h.ok, true);
    const tm = executeGmCommand({ config, store, serverNow: 1766304000 }, "time");
    assert.equal(tm.ok, true);
    const sr = executeGmCommand({ config, store }, "search 星钻");
    assert.equal(sr.ok, true);
    assert.ok(sr.reply.includes("星钻"));
    const fail = executeGmCommand({ config, store }, "gold 100");
    assert.equal(fail.ok, false);
  }

  // 前缀与大小写：help / /help / !help / HELP / h / ?
  for (const cmd of ["help", "/help", "!help", "HELP", "/  h", "!?", "help res", "help hero", "help sys"]) {
    const { res } = run(cmd);
    assert.equal(res.ok, true, `expected ok for ${cmd}`);
    assert.equal(res.command, "help");
  }
  assert.ok(run("help").res.reply.includes("OpenPixelCityServer"));
  assert.equal(run("").res.ok, false);
  assert.equal(run("/").res.ok, false);
  assert.equal(run("nosuchcmd").res.ok, false);
  assert.ok(run("nosuchcmd").res.reply.includes("未知指令"));

  // push: false 不触发 ctx.send；ctx.push 兜底可触发
  {
    const rNoPush = run("gold 10", { push: false });
    assert.equal(rNoPush.res.ok, true);
    assert.equal(rNoPush.sent.length, 0);
    assert.ok(rNoPush.res.pushes.some((p) => p.id === 11101));

    const pushedFallback = [];
    const resFb = executeGmCommand(
      { player, store, config, push: (id, data) => pushedFallback.push({ id, data }) },
      "gold 5",
    );
    assert.equal(resFb.ok, true);
    assert.equal(pushedFallback.length, resFb.pushes.length);
  }

  // status / info
  {
    const { res } = run("status");
    assert.equal(res.ok, true);
    assert.ok(res.reply.includes("GM测试员"));
    assert.equal(run("/INFO").res.ok, true);
  }

  // gold / diamond / coin
  {
    const beforeGold = player.state.core.currency.g2o3ld;
    const beforeCoin = player.state.core.currency.c2o3in;
    const g = run("/gold 1000");
    assert.equal(g.res.ok, true);
    assert.equal(player.state.core.currency.g2o3ld, beforeGold + 1000);
    assert.equal(g.sent.filter((p) => p.id === 11101).length, 1);
    assert.equal(g.sent[0].data.g2o3ld, beforeGold + 1000);

    const d = run("!diamond 250");
    assert.equal(d.res.ok, true);
    assert.equal(player.state.core.currency.g2o3ld, beforeGold + 1250);

    const c = run("coin 50000");
    assert.equal(c.res.ok, true);
    assert.equal(player.state.core.currency.c2o3in, beforeCoin + 50000);

    // 非法参数
    assert.equal(run("gold").res.ok, false);
    assert.equal(run("gold 0").res.ok, false);
    assert.equal(run("gold -10").res.ok, false);
    assert.equal(run("coin abc").res.ok, false);
    assert.equal(run("gold 1.5").res.ok, false);

    // 超大值钳制，不超过 int32 安全上限
    const huge = run("diamond 9999999999");
    assert.equal(huge.res.ok, true);
    assert.equal(player.state.core.currency.g2o3ld, Math.min(2099999999, beforeGold + 1250 + 2000000000));
  }

  // item / give（货币、普通道具、装备、无效 ID、非法数量、背包满）
  {
    const curWoodBefore = player.state.core.currency.wood;
    const rCur = run("item 34 500"); // 魔王币 -> wood
    assert.equal(rCur.res.ok, true);
    assert.equal(player.state.core.currency.wood, curWoodBefore + 500);
    assert.ok(rCur.sent.some((p) => p.id === 11101));

    const ticketId = 20210100; // 招募卷
    assert.ok(itemConfig(config, ticketId));
    const tBefore = bagCount(player.state.core, ticketId);
    const rItem = run(`give ${ticketId} 10`);
    assert.equal(rItem.res.ok, true);
    assert.equal(bagCount(player.state.core, ticketId), tBefore + 10);
    assert.ok(rItem.sent.some((p) => p.id === 11303));

    // 默认数量=1
    const rOne = run(`item ${ticketId}`);
    assert.equal(rOne.res.ok, true);
    assert.equal(bagCount(player.state.core, ticketId), tBefore + 11);

    // 装备类（不叠加，每件独立 UID）
    const equipId = 33200101;
    const eqBefore = player.state.core.bag.items.length;
    const rEq = run(`item ${equipId} 2`);
    assert.equal(rEq.res.ok, true);
    assert.equal(player.state.core.bag.items.length, eqBefore + 2);
    assert.equal(rEq.sent.find((p) => p.id === 11303).data.l2i3st.length, 2);

    // 无效 ID / 参数
    assert.equal(run("item").res.ok, false);
    assert.equal(run("item 987654321 1").res.ok, false);
    assert.equal(run(`item ${ticketId} 0`).res.ok, false);
    assert.equal(run(`item ${ticketId} -5`).res.ok, false);
    assert.equal(run("item xyz 3").res.ok, false);

    // 背包满拒绝新格子
    const oldCap = player.state.core.bag.capacity;
    player.state.core.bag.capacity = player.state.core.bag.items.length;
    assert.equal(run("item 30150001 1").res.ok, false);
    player.state.core.bag.capacity = oldCap;
  }

  // bag / delitem / clearbag
  {
    const b = run("bag");
    assert.equal(b.res.ok, true);
    assert.ok(b.res.reply.includes("招募卷"));

    assert.equal(run("delitem").res.ok, false);
    assert.equal(run("delitem 987654321 1").res.ok, false);
    assert.equal(run("delitem 20210100 9999").res.ok, false);
    assert.equal(run("delitem 20210100 -1").res.ok, false);

    const dPart = run("delitem 20210100 5");
    assert.equal(dPart.res.ok, true);
    assert.equal(bagCount(player.state.core, 20210100), 6);
    assert.ok(dPart.sent.some((p) => p.id === 11303));

    const dAll = run("delitem 20210100 all");
    assert.equal(dAll.res.ok, true);
    assert.equal(bagCount(player.state.core, 20210100), 0);
    assert.ok(dAll.sent.some((p) => p.id === 11304));

    const clr = run("clearbag");
    assert.equal(clr.res.ok, true);
    assert.equal(player.state.core.bag.items.length, 0);
    assert.ok(clr.sent.some((p) => p.id === 11304));
    assert.ok(run("clearbag").res.reply.includes("为空"));
    assert.ok(run("bag").res.reply.includes("为空"));
  }

  // search（中文关键词、精确 ID、屏蔽英雄排除、空参数、无命中）
  {
    const sHero = run("search 白泽");
    assert.equal(sHero.res.ok, true);
    assert.ok(sHero.res.reply.includes("505010 白泽"));

    const sId = run("search 20210100");
    assert.equal(sId.res.ok, true);
    assert.ok(sId.res.reply.includes("招募卷"));

    const sShield = run("search 主角");
    assert.equal(sShield.res.ok, true);
    assert.equal(sShield.res.reply.includes("999999"), false);

    assert.equal(run("search").res.ok, false);
    assert.ok(run("search 完全不存在的关键词xyz999").res.reply.includes("未找到"));
  }

  // hero & heroall
  {
    const hBefore = player.state.core.heroes.list.length;
    const hOk = run("hero 105010 50 8"); // 青龙
    assert.equal(hOk.res.ok, true);
    assert.equal(player.state.core.heroes.list.length, hBefore + 1);
    const added = player.state.core.heroes.list.at(-1);
    assert.equal(added.b2a3se_id, 105010);
    assert.equal(added.l2e3vel, 50);
    assert.equal(added.s2t3ar, 8);
    assert.ok(hOk.sent.some((p) => p.id === 12000));
    assert.ok(hOk.sent.some((p) => p.id === 11101));

    // 低星自动调整到初始星级
    const hLowStar = run("hero 105010 10 1");
    assert.equal(hLowStar.res.ok, true);
    assert.equal(player.state.core.heroes.list.at(-1).s2t3ar, 5);

    // 屏蔽角色/主角/不存在/参数非法
    assert.equal(run("hero").res.ok, false);
    assert.equal(run("hero 999999").res.ok, false);
    assert.equal(run("hero 900010").res.ok, false);
    assert.equal(run("hero 777777").res.ok, false);
    assert.equal(run("hero 105010 0").res.ok, false);
    assert.equal(run("hero 105010 1001").res.ok, false);
    assert.equal(run("hero 105010 10 99").res.ok, false);

    // heroall：补齐全部 90 个可玩英雄，排除 shield=1
    const ha1 = run("heroall");
    assert.equal(ha1.res.ok, true);
    const uniqueOwned = new Set(player.state.core.heroes.list.map((h) => h.b2a3se_id));
    assert.equal(uniqueOwned.size, 90);
    assert.equal(uniqueOwned.has(999999), false);
    assert.equal(uniqueOwned.has(900010), false);
    assert.ok(ha1.sent.some((p) => p.id === 12000));

    // 再次 heroall 跳过全部，不重复添加/推送
    const ha2 = run("heroall");
    assert.equal(ha2.res.ok, true);
    assert.ok(ha2.res.reply.includes("新增 0 名"));
    assert.equal(ha2.sent.length, 0);
  }

  // lv / level / exp
  {
    const lvRes = run("level 25");
    assert.equal(lvRes.res.ok, true);
    assert.equal(player.level, 25);
    assert.equal(player.state.core.currency.e2x3p, 0);
    assert.ok(lvRes.sent.some((p) => p.id === 11101));

    assert.equal(run("lv").res.ok, false);
    assert.equal(run("lv 0").res.ok, false);
    assert.equal(run("lv 301").res.ok, false);
    assert.equal(run("lv abc").res.ok, false);

    run("lv 1");
    const eNeed = config.get("e4x5p_cfg")["1"]["1"].e2x3p;
    const expRes = run(`exp ${eNeed + 10}`);
    assert.equal(expRes.res.ok, true);
    assert.ok(player.level >= 2);
    assert.equal(run("exp -5").res.ok, false);
    assert.equal(run("exp").res.ok, false);
  }

  // stage
  {
    const st1 = run("stage 101001");
    assert.equal(st1.res.ok, true);
    const ml = ensureMainlineState(player).st;
    assert.equal(ml.guard, 101001);
    assert.equal(ml.city, 1);
    assert.equal(ml.chapter, 0);
    assert.ok(st1.sent.some((p) => p.id === 16000));
    assert.ok(st1.sent.some((p) => p.id === 11101));

    // 章节末关：chapter 应记为已完成
    const g3 = config.get("m4a5in_guard_cfg")["3"];
    const ch1Last = Math.max(...Object.values(g3).filter((r) => r.c2h3apter_id === 1).map((r) => r.g2u3ard_id));
    const st2 = run(`stage ${ch1Last}`);
    assert.equal(st2.res.ok, true);
    assert.equal(ensureMainlineState(player).st.chapter, 1);

    assert.equal(run("stage").res.ok, false);
    assert.equal(run("stage 9999999").res.ok, false);
    assert.equal(run("stage abc").res.ok, false);
  }

  // mail（含引号标题/内容 + 货币与道具附件 + claimMail 实际可领）
  {
    const mailCountBefore = player.state.core.mails.list.length;
    assert.equal(run("mail 仅标题").res.ok, false);
    assert.equal(run('mail "bad" "bad" 99999999:1').res.ok, false);
    assert.equal(run('mail "bad" "bad" badformat').res.ok, false);
    assert.equal(player.state.core.mails.list.length, mailCountBefore);

    const goldBefore = player.state.core.currency.g2o3ld;
    const mOk = run('mail "测试 标题" "你好 世界" 1:100,20210100:3');
    assert.equal(mOk.res.ok, true);
    assert.equal(player.state.core.mails.list.length, mailCountBefore + 1);
    const created = player.state.core.mails.list.at(-1);
    assert.equal(created.t2i3tle, "测试 标题");
    assert.equal(created.c2o3ntent, "你好 世界");
    assert.equal(created.f2r3om_name, GM_BOT_NAME);
    assert.deepEqual(created.a2s3sets, [{ t2y3pe: 1, v2a3l: 100 }]);
    assert.equal(created.i2t3em[0].b2a3se_id, 20210100);
    assert.equal(created.i2t3em[0].n2u3m, 3);
    assert.ok(mOk.sent.some((p) => p.id === 11401));
    assert.ok(mOk.sent.some((p) => p.id === 11499));

    const claimRes = claimMail({ player, store, config, data: { t2y3pe: 1, i2d3s: [{ i2d: created.i2d }] } });
    assert.equal(claimRes.i2d3s.length, 1);
    assert.equal(player.state.core.currency.g2o3ld, goldBefore + 100);
    assert.equal(bagCount(player.state.core, 20210100), 3);
  }

  // resetdaily（仅影响当前玩家，不碰其他玩家）
  {
    player.state.core.tasks.activity.active = 80;
    player.state.core.tasks.activity.claimed = { 1: 1 };
    ensureMainlineState(player).st.hangUp.freeUsed = 3;
    ensureMainlineState(player).st.hangUp.paidUsed = 2;
    player.state.core.rank = { claimedAwards: [], likeDay: "2025-12-21", likedByType: { 1: [123] } };

    other.state.core.tasks.activity.active = 55;
    ensureMainlineState(other).st.hangUp.freeUsed = 2;

    const rd = run("resetdaily");
    assert.equal(rd.res.ok, true);
    assert.equal(player.state.core.tasks.activity.active, 0);
    assert.deepEqual(player.state.core.tasks.activity.claimed, {});
    assert.equal(player.state.battle.mainline.hangUp.freeUsed, 0);
    assert.equal(player.state.battle.mainline.hangUp.paidUsed, 0);
    assert.deepEqual(player.state.core.rank.likedByType, {});
    assert.ok(rd.sent.some((p) => p.id === 16100));

    // 其他玩家未被修改
    assert.equal(other.state.core.tasks.activity.active, 55);
    assert.equal(other.state.battle.mainline.hangUp.freeUsed, 2);
  }

  // time（2025-12-21 16:00:00 UTC+8，周日 -> 8h 后日/周重置）
  {
    const tm = run("time");
    assert.equal(tm.res.ok, true);
    assert.ok(tm.res.reply.includes("2025-12-21 16:00:00 UTC+8"));
    assert.ok(tm.res.reply.includes("2025-12-22 00:00:00 UTC+8"));
    assert.ok(tm.res.reply.includes("8时0分0秒后"));
  }

  // prosperity & finishbuild
  {
    const { city } = ensureCityState(player);
    assert.ok(city && Array.isArray(city.buildings) && city.buildings.length > 0);
    const pr = run("prosperity");
    assert.equal(pr.res.ok, true);
    assert.ok(pr.res.reply.includes("主城繁荣度"));

    // 构造一座升级中的建筑（使用真实配置行）
    const b = city.buildings[0];
    const t = cityTables(config);
    const targetLv = Math.max(1, Number(b.level || 0) + 1);
    const row = levelRow(t, b.id, targetLv) || { prosperity: 100 };
    b.state = ARCH_STATE.UPGRADE;
    b.pending_from = ARCH_STATE.USE;
    b.pending_target = targetLv;
    b.total_sec = 600;
    b.finish_tick = 1766304000 + 600;
    b.build_tick = 1766304000;

    const fb = run("finishbuild");
    assert.equal(fb.res.ok, true);
    assert.equal(b.state, ARCH_STATE.USE);
    assert.equal(b.level, targetLv);
    assert.equal(b.finish_tick, 0);
    if (row.prosperity !== undefined) assert.equal(b.prosperity, Number(row.prosperity));
    assert.ok(fb.sent.some((p) => p.id === 13311));
    assert.ok(fb.sent.some((p) => p.id === 13307));
    assert.ok(fb.sent.some((p) => p.id === 11101));

    const fb2 = run("finishbuild");
    assert.equal(fb2.res.ok, true);
    assert.ok(fb2.res.reply.includes("没有建造"));
  }

  // 持久化校验：重启 store 后所有修改仍在，且 GM_BOT_ID 不存在于 store.players
  {
    const reloaded = createStore({ dataDir });
    const rp = reloaded.getPlayer(player.id);
    assert.ok(rp);
    assert.equal(rp.state.core.heroes.list.length, player.state.core.heroes.list.length);
    assert.equal(rp.state.core.currency.g2o3ld, player.state.core.currency.g2o3ld);
    assert.equal(rp.state.battle.mainline.guard, player.state.battle.mainline.guard);
    assert.equal(rp.state.core.mails.list.length, player.state.core.mails.list.length);
    assert.equal(reloaded.getPlayer(GM_BOT_ID), null);
  }
});

test("systems/gm: permission gating via runtimeSettings and account.allowGm", async (t) => {
  const protocol = loadProtocol(path.join(gameRoot, "_meta", "xkpro.decoded.json"));
  const config = await loadConfigs(gameRoot);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "xkc-gm-gate-"));
  t.after(() => {
    try { fs.rmSync(dataDir, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  const store = createStore({ dataDir });
  const acc = store.getOrCreateAccount("u-gate", { channel: "local" });
  const player = store.createPlayer("u-gate", { name: "权限测试", sex: 1 });
  ensureCore(player, config);
  store.savePlayer(player);

  const goldBefore = player.state.core.currency.g2o3ld;

  // isGmAllowedFor helper checks
  assert.equal(isGmAllowedFor(undefined, undefined), true);
  assert.equal(isGmAllowedFor({ allowGm: true }, { gmEnabled: false, defaultAllowNewUsers: true }), false);
  assert.equal(isGmAllowedFor({ allowGm: false }, { gmEnabled: true, defaultAllowNewUsers: true }), false);
  assert.equal(isGmAllowedFor({ allowGm: true }, { gmEnabled: true, defaultAllowNewUsers: false }), true);
  assert.equal(isGmAllowedFor({ allowGm: null }, { gmEnabled: true, defaultAllowNewUsers: false }), false);
  assert.equal(isGmAllowedFor({}, { gmEnabled: true, defaultAllowNewUsers: false }), false);
  assert.equal(isGmAllowedFor({}, { gmEnabled: true, defaultAllowNewUsers: true }), true);

  // 1. gmEnabled === false blocks even help and gold, even when account.allowGm === true
  {
    const sent = [];
    const ctx = {
      player,
      account: { ...acc, allowGm: true },
      runtimeSettings: { gmEnabled: false, defaultAllowNewUsers: true },
      store,
      config,
      proto: protocol,
      send: (id, data) => sent.push({ id, data }),
    };
    const rHelp = executeGmCommand(ctx, "help");
    assert.deepEqual(rHelp, {
      handled: true,
      ok: false,
      command: "help",
      reply: "管理员已关闭服务端指令功能",
      pushes: [],
    });
    const rGold = executeGmCommand(ctx, "/gold 999");
    assert.equal(rGold.handled, true);
    assert.equal(rGold.ok, false);
    assert.equal(rGold.command, "gold");
    assert.equal(rGold.reply, "管理员已关闭服务端指令功能");
    assert.deepEqual(rGold.pushes, []);
    assert.equal(sent.length, 0);
    assert.equal(player.state.core.currency.g2o3ld, goldBefore);
  }

  // 2. account.allowGm === false blocks even when gmEnabled === true and defaultAllowNewUsers === true
  {
    const sent = [];
    const ctx = {
      player,
      account: { ...acc, allowGm: false },
      runtimeSettings: { gmEnabled: true, defaultAllowNewUsers: true },
      store,
      config,
      proto: protocol,
      send: (id, data) => sent.push({ id, data }),
    };
    const r = executeGmCommand(ctx, "gold 500");
    assert.deepEqual(r, {
      handled: true,
      ok: false,
      command: "gold",
      reply: "管理员已禁止你使用指令",
      pushes: [],
    });
    assert.equal(sent.length, 0);
    assert.equal(player.state.core.currency.g2o3ld, goldBefore);
  }

  // 3. defaultAllowNewUsers === false blocks accounts without explicit allowGm
  {
    const ctx = {
      player,
      account: { ...acc },
      runtimeSettings: { gmEnabled: true, defaultAllowNewUsers: false },
      store,
      config,
      proto: protocol,
    };
    const r = executeGmCommand(ctx, "gold 500");
    assert.equal(r.ok, false);
    assert.equal(r.reply, "管理员已禁止你使用指令");
    assert.equal(player.state.core.currency.g2o3ld, goldBefore);
  }

  // 4. account.allowGm === true overrides defaultAllowNewUsers === false
  {
    const sent = [];
    const ctx = {
      player,
      account: { ...acc, allowGm: true },
      runtimeSettings: { gmEnabled: true, defaultAllowNewUsers: false },
      store,
      config,
      proto: protocol,
      send: (id, data) => sent.push({ id, data }),
    };
    const r = executeGmCommand(ctx, "gold 500");
    assert.equal(r.handled, true);
    assert.equal(r.ok, true);
    assert.equal(r.command, "gold");
    assert.equal(player.state.core.currency.g2o3ld, goldBefore + 500);
    assert.ok(sent.some((p) => p.id === 11101));
  }
});
