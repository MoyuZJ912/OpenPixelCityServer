// Activities Extra Batch B — xkwjmjctrl.ts（无尽秘境，16 协议）
// 32409 怪物战斗走 simulateBattle() 真实多回合战斗模拟 + 32410 回包（含 replay_id/objects/p_stat）与发奖推进层数。
import {
  toNum,
  clampInt,
  fillReply,
  nowMs,
  nowSec,
  todayKey,
  getBucket,
  savePlayer,
  readConfig,
  parseGoodsStr,
  grantItems,
  spendItems,
  safePlayerBrief,
} from "../ext-helpers.js";
import { simulateBattle, build30001Packet } from "../battle/engine.js";

const PATH = "systems/activities/act-extra-b.js";
const COIN_BASE_ID = 20300361;
const PERIOD_SEC = 7 * 24 * 60 * 60;

function readWjmjCfg(config) {
  const cfg = readConfig(config, "endless_realm_cfg") || {};
  const s1 = cfg["1"] || {};
  const s3 = cfg["3"] || {};
  const s5 = cfg["5"] || {};
  const s7 = cfg["7"] || {};
  const s9 = cfg["9"] || {};
  const v = (k, def) => (s1[k] !== undefined && s1[k] !== null ? s1[k].v2a3lue : def);
  const buyCostList = parseGoodsStr(String(v("buy_cost", "[{1,5}]")));
  const buyCostItem = buyCostList[0] || { id: 1, num: 5 };
  const stages = {};
  for (const [k, r] of Object.entries(s3)) {
    const id = toNum(r?.s2t3age_id ?? k, 0);
    if (id <= 0) continue;
    stages[id] = {
      id,
      per_id: toNum(r.per_id, 0),
      next_id: toNum(r.n2e3xt_id, 0),
      box_rewards: [
        parseGoodsStr(r.box_reward1),
        parseGoodsStr(r.box_reward2),
        parseGoodsStr(r.box_reward3),
      ],
      rapid_reward: parseGoodsStr(r.rapid_reward),
    };
  }
  const freeBuffIds = [];
  const shopBuffIds = [];
  const buffMap = {};
  for (const [k, r] of Object.entries(s9)) {
    const id = toNum(r?.i2d ?? k, 0);
    if (id <= 0) continue;
    const coin = Math.max(0, toNum(r.c2o3in, 0));
    buffMap[id] = { id, coin };
    if (coin > 0) shopBuffIds.push(id);
    else freeBuffIds.push(id);
  }
  freeBuffIds.sort((a, b) => a - b);
  shopBuffIds.sort((a, b) => a - b);
  return {
    maxPower: Math.max(10, toNum(v("max_power", 80), 80)),
    initPower: Math.max(10, toNum(v("init_power", 80), 80)),
    battleCost: Math.max(1, toNum(v("battle_cost", 10), 10)),
    shopNum: Math.max(1, toNum(v("shop_num", 6), 6)),
    buffChoose: Math.max(1, toNum(v("buff_choose", 3), 3)),
    maxFailTimes: Math.max(1, toNum(v("max_fail_times", 5), 5)),
    buyNum: Math.max(1, toNum(v("buy_num", 10), 10)),
    buyCostItem,
    dailyBuyTimes: Math.max(1, toNum(v("daily_buy_times", 6), 6)),
    rapidCost: Math.max(1, toNum(v("rapid_cost", 10), 10)),
    maxLayer: Math.max(10, toNum(v("max_layer", 30), 30)),
    initStageId: toNum(v("init_stage_id", 10001), 10001),
    maxStageId: toNum(v("max_stage_id", 10020), 10020),
    maxReduceStage: Math.max(0, toNum(v("max_reduce_stage", 5), 5)),
    stages,
    s5,
    s7,
    buffMap,
    freeBuffIds,
    shopBuffIds,
  };
}

function getHeroList(player) {
  const raw = player?.state?.core?.heroes;
  if (Array.isArray(raw)) return raw;
  if (raw && Array.isArray(raw.list)) return raw.list;
  return [];
}

function pickShopBuffs(cfg, seed) {
  const pool = cfg.shopBuffIds;
  if (pool.length === 0) return [];
  const out = [];
  const count = Math.min(cfg.shopNum, pool.length);
  for (let i = 0; i < count; i++) {
    const id = pool[(Math.abs(seed) + i) % pool.length];
    out.push({ id, pos: i + 1, status: 0 });
  }
  return out;
}

function makeLayerEvent(st, cfg, cfgId, childId, brief) {
  const tpl = cfg.s5[String(cfgId)] || cfg.s5["1"] || { i2d: 1, t2y3pe: 1 };
  const evtType = toNum(tpl.t2y3pe, 1);
  const evtId = st.event_id_seq++;
  const stageIdx = Math.max(1, st.now_stage - cfg.initStageId + 1);
  const layerFactor = 1 + (st.layer - 1) * 0.08 + (stageIdx - 1) * 0.15;
  const monFc = Math.max(500, Math.round((evtType === 3 ? 2500 : evtType === 2 ? 1500 : 900) * layerFactor));
  const maxHp = Math.max(1000, monFc * 5);

  const evt = {
    id: evtId,
    cfg_id: toNum(cfgId, 1),
    type: evtType,
    status: 1,
    mon_events: [],
    box_events: [],
    meet_events: [],
    buff_events: [],
  };
  if (evtType === 1 || evtType === 2 || evtType === 3) {
    evt.mon_events = [{
      hp: maxHp,
      max_hp: maxHp,
      cd_time: 0,
      fail: 0,
      player_id: brief.id,
      server_id: 1,
      name: String(tpl.n2a3me || "秘境守卫"),
      lev: clampInt(20 + st.layer * 2 + stageIdx * 3, 1, 65535),
      show: [],
      fc: monFc,
      mon_buff: [],
    }];
  } else if (evtType === 6) {
    evt.box_events = [{ id: toNum(childId || cfgId, cfgId) }];
  } else if (evtType === 8) {
    const buffIds = pickFreeBuffIds(cfg, st.layer + evtId);
    evt.buff_events = [{ buff_ids: buffIds.map((buff_id) => ({ buff_id })) }];
  } else {
    evt.meet_events = [{ meet_ids: [{ meet_id: toNum(childId || cfgId, cfgId) }] }];
  }
  return evt;
}

function pickFreeBuffIds(cfg, seed) {
  const pool = cfg.freeBuffIds;
  if (pool.length === 0) return [];
  const count = Math.min(cfg.buffChoose, pool.length);
  const out = [];
  for (let i = 0; i < count; i++) {
    out.push(pool[(Math.abs(seed * 7) + i * 3) % pool.length]);
  }
  return out;
}

function addSmallLog(st, key) {
  if (!Array.isArray(st.logs_small)) st.logs_small = [];
  const idx = st.logs_small.length > 0 ? toNum(st.logs_small[st.logs_small.length - 1].index, 0) + 1 : 1;
  st.logs_small.push({ index: idx, key: clampInt(key, 1, 32767) });
  if (st.logs_small.length > 15) st.logs_small.splice(0, st.logs_small.length - 15);
}

function addBoxItem(st, itemId, num) {
  if (itemId <= 0 || num <= 0) return;
  const ex = st.box_list.find((b) => b.base_id === itemId);
  if (ex) ex.num += num;
  else st.box_list.push({ base_id: itemId, num });
}

function getWjmjState(ctx, cfg) {
  const ms = nowMs(ctx);
  const sec = nowSec(ctx);
  const dk = todayKey(ms);
  const extraB = getBucket(ctx.player, "activities", "extraB", () => ({}));
  let dirty = false;
  if (!extraB.wjmj || typeof extraB.wjmj !== "object") {
    extraB.wjmj = {
      day: "",
      periodStart: sec,
      periodEnd: sec + PERIOD_SEC,
      stage: cfg.initStageId,
      last_max_stage: 0,
      stage_map: {},
      energy: cfg.initPower,
      buy_times: 0,
      now_stage: 0,
      layer: 0,
      b_times: cfg.maxFailTimes,
      coin: 0,
      event_id_seq: 1,
      event_list: [],
      box_list: [],
      buffs: [],
      select_list: [],
      select_buff: [],
      shop_buffs: [],
      de_buff_num: 0,
      logs_small: [],
    };
    dirty = true;
  }
  const st = extraB.wjmj;
  if (!st.stage_map || typeof st.stage_map !== "object") { st.stage_map = {}; dirty = true; }
  if (!Array.isArray(st.event_list)) { st.event_list = []; dirty = true; }
  if (!Array.isArray(st.box_list)) { st.box_list = []; dirty = true; }
  if (!Array.isArray(st.buffs)) { st.buffs = []; dirty = true; }
  if (!Array.isArray(st.select_list)) { st.select_list = []; dirty = true; }
  if (!Array.isArray(st.select_buff)) { st.select_buff = []; dirty = true; }
  if (!Array.isArray(st.shop_buffs)) { st.shop_buffs = []; dirty = true; }
  if (!Array.isArray(st.logs_small)) { st.logs_small = []; dirty = true; }
  if (st.stage < cfg.initStageId) { st.stage = cfg.initStageId; dirty = true; }
  if (!st.periodStart || sec >= st.periodEnd) {
    st.periodStart = sec;
    st.periodEnd = sec + PERIOD_SEC;
    if (st.stage > cfg.initStageId && st.last_max_stage < st.stage - 1) {
      st.last_max_stage = st.stage - 1;
    }
    dirty = true;
  }
  if (st.day !== dk) {
    st.day = dk;
    st.buy_times = 0;
    dirty = true;
  }
  if (st.shop_buffs.length === 0) {
    st.shop_buffs = pickShopBuffs(cfg, st.stage + st.layer + 1);
    dirty = true;
  }
  if (dirty) savePlayer(ctx);
  return st;
}

function getStageEntry(st, stageId) {
  const key = String(stageId);
  if (!st.stage_map[key]) st.stage_map[key] = { pass_status: 0, award_ids: [] };
  if (!Array.isArray(st.stage_map[key].award_ids)) st.stage_map[key].award_ids = [];
  return st.stage_map[key];
}

function buildStageList(st, cfg) {
  const out = [];
  const ids = Object.keys(cfg.stages).map((k) => toNum(k, 0)).filter((n) => n > 0).sort((a, b) => a - b);
  for (const id of ids) {
    const entry = st.stage_map[String(id)];
    if (!entry && id > st.stage) continue;
    const passStatus = entry ? toNum(entry.pass_status, 0) : 0;
    const awardIds = entry && Array.isArray(entry.award_ids) ? entry.award_ids : [];
    out.push({
      id,
      pass_status: passStatus,
      award_ids: awardIds.map((award_id) => ({ award_id })),
    });
  }
  return out;
}

export function buildWjmjHandlers(protocol) {
  return [
    {
      id: 32401,
      status: "implemented",
      path: PATH,
      note: "无尽秘境主界面信息",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        const brief = safePlayerBrief(ctx.player);
        savePlayer(ctx);
        return fillReply(protocol, 32401, {
          start_time: st.periodStart,
          end_time: st.periodEnd,
          stage: st.stage,
          now_stage: st.now_stage,
          stage_list: buildStageList(st, cfg),
          energy: st.energy,
          buy_times: st.buy_times,
          fc: brief.fc,
          last_max_stage: st.last_max_stage,
        });
      },
    },
    {
      id: 32402,
      status: "implemented",
      path: PATH,
      note: "进入指定难度关卡（扣体力并初始化第1层事件）",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        const stage = toNum(ctx.data?.stage, 0);
        if (!cfg.stages[stage]) {
          return fillReply(protocol, 32402, { code: 0, msg: "关卡不存在", stage: st.now_stage });
        }
        if (st.now_stage > 0) {
          return fillReply(protocol, 32402, { code: 0, msg: "已有进行中的探索", stage: st.now_stage });
        }
        if (stage > st.stage) {
          return fillReply(protocol, 32402, { code: 0, msg: "前置关卡未解锁", stage: 0 });
        }
        const entry = getStageEntry(st, stage);
        if (entry.pass_status >= 3) {
          return fillReply(protocol, 32402, { code: 0, msg: "该关卡已通关", stage: 0 });
        }
        if (st.energy < cfg.battleCost) {
          return fillReply(protocol, 32402, { code: 0, msg: "体力不足", stage: 0 });
        }
        const brief = safePlayerBrief(ctx.player);
        st.energy -= cfg.battleCost;
        st.now_stage = stage;
        st.layer = 1;
        st.b_times = cfg.maxFailTimes;
        st.coin = 0;
        st.box_list = [];
        st.buffs = [];
        st.select_list = [];
        st.select_buff = [];
        st.de_buff_num = 0;
        st.logs_small = [];
        st.shop_buffs = pickShopBuffs(cfg, stage + brief.id);
        st.event_list = [makeLayerEvent(st, cfg, 1, 1, brief)];
        addSmallLog(st, 1);
        savePlayer(ctx);
        return fillReply(protocol, 32402, { code: 1, msg: "ok", stage });
      },
    },
    {
      id: 32403,
      status: "implemented",
      path: PATH,
      note: "查询当前层状态与事件列表",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        return fillReply(protocol, 32403, {
          stage: st.now_stage,
          layer: st.layer,
          b_times: st.b_times,
          coin: st.coin,
          event_list: st.event_list,
          box_list: st.box_list,
          buffs: st.buffs,
          select_list: st.select_list,
          select_buff: st.select_buff,
        });
      },
    },
    {
      id: 32406,
      status: "implemented",
      path: PATH,
      note: "探索推进并生成下一层分支选择",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        if (st.now_stage <= 0) {
          return fillReply(protocol, 32406, { code: 0, msg: "当前不在探索中", select_list: [] });
        }
        const activeEvt = st.event_list.find((e) => e.status === 1);
        if (activeEvt) {
          return fillReply(protocol, 32406, { code: 0, msg: "请先完成当前事件", select_list: [] });
        }
        if (st.select_buff.length > 0) {
          return fillReply(protocol, 32406, { code: 1, msg: "ok", select_list: st.select_list });
        }
        if (st.layer >= cfg.maxLayer) {
          return fillReply(protocol, 32406, { code: 0, msg: "已达最高层", select_list: [] });
        }
        if (st.select_list.length === 0) {
          const s5Keys = Object.keys(cfg.s5 || {}).map((k) => toNum(k, 0)).filter((n) => n > 0);
          const maxCfgId = s5Keys.length > 0 ? Math.max(...s5Keys) : 21;
          const clampOpt = (id) => {
            const cid = Math.max(1, Math.min(maxCfgId, id));
            return { id: cid, child_id: cid };
          };
          const nextLayer = st.layer + 1;
          const tier = nextLayer <= 10 ? 0 : nextLayer <= 20 ? 10 : 20;
          if (nextLayer === 10 || nextLayer === 20 || nextLayer === 30) {
            st.select_list = [clampOpt(tier + 3)];
          } else {
            const opts = [
              clampOpt(tier + 1),
              clampOpt(tier + 5),
              clampOpt(tier + 6),
            ];
            if (nextLayer % 2 === 0) opts[1] = clampOpt(tier + 2);
            const seen = new Set();
            st.select_list = opts.filter((o) => (seen.has(o.id) ? false : (seen.add(o.id), true)));
          }
          savePlayer(ctx);
        }
        return fillReply(protocol, 32406, { code: 1, msg: "ok", select_list: st.select_list });
      },
    },
    {
      id: 32407,
      status: "implemented",
      path: PATH,
      note: "选择下一层分支事件并推进层数",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        if (st.now_stage <= 0) {
          return fillReply(protocol, 32407, { code: 0, msg: "当前不在探索中" });
        }
        const id = toNum(ctx.data?.id, 0);
        const childId = toNum(ctx.data?.child_id, 0);
        const pick = st.select_list.find((s) => s.id === id && (childId === 0 || s.child_id === childId));
        if (!pick) {
          return fillReply(protocol, 32407, { code: 0, msg: "无效选项" });
        }
        const brief = safePlayerBrief(ctx.player);
        st.layer = Math.min(cfg.maxLayer, st.layer + 1);
        st.select_list = [];
        st.select_buff = [];
        const evt = makeLayerEvent(st, cfg, pick.id, pick.child_id, brief);
        st.event_list = [evt];
        addSmallLog(st, evt.type === 1 ? 2 : evt.type === 2 ? 3 : evt.type === 3 ? 4 : evt.type === 8 ? 5 : evt.type === 6 ? 6 : 1);
        savePlayer(ctx);
        return fillReply(protocol, 32407, { code: 1, msg: "ok" });
      },
    },
    {
      id: 32408,
      status: "implemented",
      path: PATH,
      note: "选择秘境增益卡牌",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        if (st.now_stage <= 0) {
          return fillReply(protocol, 32408, { code: 0, msg: "当前不在探索中" });
        }
        const buffId = toNum(ctx.data?.buff_id, 0);
        const valid = st.select_buff.some((b) => toNum(b.buff_id, 0) === buffId) && Boolean(cfg.buffMap[buffId]);
        if (!valid) {
          return fillReply(protocol, 32408, { code: 0, msg: "无效增益卡牌" });
        }
        st.buffs.push({ buff_id: buffId, type: 2, left: 0 });
        st.select_buff = [];
        for (const e of st.event_list) if (e.status === 1) e.status = 2;
        addSmallLog(st, 10);
        savePlayer(ctx);
        return fillReply(protocol, 32408, { code: 1, msg: "ok" });
      },
    },
    {
      id: 32409,
      status: "implemented",
      path: PATH,
      note: "执行当前层事件/战斗（simulateBattle多回合战报+32410推送+真实发奖推进层数）",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        if (st.now_stage <= 0) {
          return fillReply(protocol, 32409, { code: 0, msg: "当前不在探索中", event_id: 0 });
        }
        const eventId = toNum(ctx.data?.event_id, 0);
        const evt = eventId > 0
          ? st.event_list.find((e) => e.id === eventId && e.status === 1)
          : st.event_list.find((e) => e.status === 1);
        if (!evt) {
          return fillReply(protocol, 32409, { code: 0, msg: "没有可执行的事件", event_id: eventId });
        }

        const brief = safePlayerBrief(ctx.player);
        const hasEventRwd = Boolean(cfg.s7[String(evt.cfg_id)]);
        const rwdRow = cfg.s7[String(evt.cfg_id)] || cfg.s7["1"] || {};
        const rwdItems = parseGoodsStr(rwdRow.rwd);

        if (evt.type === 1 || evt.type === 2 || evt.type === 3) {
          const mon = evt.mon_events[0];
          const atkBonusPct = st.buffs.length * 10;
          const monFc = mon ? Math.max(100, toNum(mon.fc, 500)) : 500;
          st.replay_seq = (toNum(st.replay_seq, 0) + 1) % 1000;
          const playId = 100000 + ((nowSec(ctx) % 4000000) * 1000) + st.replay_seq;
          const sim = simulateBattle({
            player: ctx.player,
            config: ctx.config,
            atkFc: Math.max(100, toNum(brief.fc, 100)),
            enemyFc: monFc,
            enemyId: evt.id,
            enemyName: mon?.name || "秘境守卫",
            atkBonusPct,
            playId,
            battleType: 2,
            maxRounds: 20,
          });
          const win = sim.win;
          let gainedCoin = 0;
          const awardOut = [];

          if (win) {
            evt.status = 2;
            if (mon) mon.hp = 0;
            const realItems = [];
            if (evt.type === 3 && !hasEventRwd) {
              const tierMult = Math.max(1, Math.ceil(st.layer / 10));
              gainedCoin = 150 * tierMult;
              st.coin += gainedCoin;
              addBoxItem(st, COIN_BASE_ID, gainedCoin);
              awardOut.push({ base_id: COIN_BASE_ID, num: gainedCoin });
            } else {
              for (const it of rwdItems) {
                if (it.id === COIN_BASE_ID) {
                  st.coin += it.num;
                  gainedCoin += it.num;
                } else {
                  realItems.push(it);
                }
                addBoxItem(st, it.id, it.num);
                awardOut.push({ base_id: it.id, num: it.num });
              }
            }
            if (gainedCoin === 0) {
              gainedCoin = evt.type === 3 ? 150 : evt.type === 2 ? 100 : 50;
              st.coin += gainedCoin;
              addBoxItem(st, COIN_BASE_ID, gainedCoin);
              awardOut.push({ base_id: COIN_BASE_ID, num: gainedCoin });
            }
            if (realItems.length > 0) grantItems(ctx, realItems);
            addSmallLog(st, evt.type === 3 ? 9 : evt.type === 2 ? 8 : 7);

            const stageEntry = getStageEntry(st, st.now_stage);
            const milestone = st.layer >= 30 ? 3 : st.layer >= 20 ? 2 : st.layer >= 10 ? 1 : 0;
            if (milestone > stageEntry.pass_status) {
              stageEntry.pass_status = milestone;
            }
            if (st.layer >= cfg.maxLayer && milestone >= 3) {
              const stageCfg = cfg.stages[st.now_stage];
              if (stageCfg?.next_id && cfg.stages[stageCfg.next_id] && stageCfg.next_id > st.stage) {
                st.stage = stageCfg.next_id;
              }
              if (st.now_stage > st.last_max_stage) st.last_max_stage = st.now_stage;
              st.now_stage = 0;
              st.event_list = [];
              st.select_list = [];
            }
          } else {
            st.b_times = Math.max(0, toNum(st.b_times, cfg.maxFailTimes) - 1);
            st.de_buff_num = clampInt(toNum(st.de_buff_num, 0) + 1, 0, 10);
            if (mon) {
              mon.fail = toNum(mon.fail, 0) + 1;
              const dmg = Math.max(1, toNum(sim.totalDamageDealt, Math.floor(mon.max_hp * 0.25)));
              mon.hp = Math.max(1, Math.min(mon.hp, mon.max_hp) - Math.min(Math.max(0, Math.min(mon.hp, mon.max_hp) - 1), dmg));
            }
            if (st.b_times === 0) {
              st.now_stage = 0;
              st.event_list = [];
              st.select_list = [];
            }
          }

          savePlayer(ctx);
          const pushProto = protocol || ctx.proto;
          const push32410 = fillReply(pushProto, 32410, {
            coin: gainedCoin,
            replay_id: sim.playId,
            battle_type: 62,
            result: sim.resultCode,
            round_end: sim.roundEnd,
            round_max: sim.roundMax,
            objects: sim.o2b3jects,
            p_stat: sim.p2_3stat,
            is_skip: 0,
            left_num: st.b_times,
            layer: st.layer,
            award: awardOut,
          });
          if (push32410 && typeof ctx.send === "function") {
            ctx.send(30001, build30001Packet(sim, { battleType: 62 }));
            ctx.send(32410, push32410);
          }
          return fillReply(protocol, 32409, { code: 1, msg: "ok", event_id: evt.id });
        }

        if (evt.type === 6) {
          evt.status = 2;
          const realItems = [];
          for (const it of rwdItems) {
            if (it.id === COIN_BASE_ID) st.coin += it.num;
            else realItems.push(it);
            addBoxItem(st, it.id, it.num);
          }
          if (realItems.length > 0) grantItems(ctx, realItems);
          addSmallLog(st, 11);
        } else if (evt.type === 8) {
          const ids = evt.buff_events?.[0]?.buff_ids?.map((b) => toNum(b.buff_id, 0)).filter((x) => x > 0) || pickFreeBuffIds(cfg, evt.id);
          st.select_buff = ids.map((buff_id) => ({ buff_id }));
          evt.status = 2;
        } else {
          evt.status = 2;
          st.coin += 50;
          addBoxItem(st, COIN_BASE_ID, 50);
        }
        savePlayer(ctx);
        return fillReply(protocol, 32409, { code: 1, msg: "ok", event_id: evt.id });
      },
    },
    {
      id: 32411,
      status: "implemented",
      path: PATH,
      note: "购买无尽秘境体力（扣星钻限次）",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        const num = toNum(ctx.data?.num, 0);
        if (num <= 0) return fillReply(protocol, 32411, { code: 0, msg: "购买数量无效" });
        if (st.energy >= cfg.maxPower) return fillReply(protocol, 32411, { code: 0, msg: "体力已满" });
        if (st.buy_times >= cfg.dailyBuyTimes) return fillReply(protocol, 32411, { code: 0, msg: "今日购买次数已用尽" });
        const actualNum = Math.min(num, cfg.maxPower - st.energy);
        const cost = cfg.buyCostItem.num * actualNum;
        if (!spendItems(ctx, [{ id: cfg.buyCostItem.id, num: cost }])) {
          return fillReply(protocol, 32411, { code: 0, msg: "货币不足" });
        }
        st.energy = Math.min(cfg.maxPower, st.energy + actualNum);
        st.buy_times = Math.min(cfg.dailyBuyTimes, st.buy_times + Math.max(1, Math.ceil(actualNum / cfg.buyNum)));
        savePlayer(ctx);
        return fillReply(protocol, 32411, { code: 1, msg: "ok" });
      },
    },
    {
      id: 32412,
      status: "implemented",
      path: PATH,
      note: "查询秘境简短日志",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        return fillReply(protocol, 32412, { list: st.logs_small });
      },
    },
    {
      id: 32415,
      status: "implemented",
      path: PATH,
      note: "重置/退出当前秘境探索",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        st.now_stage = 0;
        st.layer = 0;
        st.event_list = [];
        st.select_list = [];
        st.select_buff = [];
        st.de_buff_num = 0;
        savePlayer(ctx);
        return fillReply(protocol, 32415, { code: 1, msg: "ok" });
      },
    },
    {
      id: 32416,
      status: "implemented",
      path: PATH,
      note: "查询秘境英雄血量与侵蚀列表",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        const heroes = getHeroList(ctx.player);
        const hpList = heroes.slice(0, 20).map((h) => ({
          id: toNum(h?.i2d ?? h?.id, 0),
          hp: 10000,
          de_buff_num: st.de_buff_num,
        })).filter((h) => h.id > 0);
        return fillReply(protocol, 32416, { hp_list: hpList });
      },
    },
    {
      id: 32417,
      status: "implemented",
      path: PATH,
      note: "查询秘境增益商店列表",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        return fillReply(protocol, 32417, { buff_list: st.shop_buffs });
      },
    },
    {
      id: 32418,
      status: "implemented",
      path: PATH,
      note: "购买秘境商店增益（扣秘境币）",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        const pos = toNum(ctx.data?.pos, 0);
        if (st.now_stage <= 0) return fillReply(protocol, 32418, { code: 0, msg: "当前不在探索中", pos });
        const slot = st.shop_buffs.find((b) => b.pos === pos);
        if (!slot) return fillReply(protocol, 32418, { code: 0, msg: "商品不存在", pos });
        if (slot.status !== 0) return fillReply(protocol, 32418, { code: 0, msg: "商品已购买", pos });
        const price = toNum(cfg.buffMap[slot.id]?.coin, 300);
        if (st.coin < price) return fillReply(protocol, 32418, { code: 0, msg: "秘境币不足", pos });
        st.coin -= price;
        slot.status = 1;
        st.buffs.push({ buff_id: slot.id, type: 2, left: 0 });
        savePlayer(ctx);
        return fillReply(protocol, 32418, { code: 1, msg: "ok", pos });
      },
    },
    {
      id: 32419,
      status: "implemented",
      path: PATH,
      note: "领取关卡阶段宝箱奖励（幂等）",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        const stageId = toNum(ctx.data?.stage_id, 0);
        const stageCfg = cfg.stages[stageId];
        if (!stageCfg) return fillReply(protocol, 32419, { code: 0, msg: "关卡不存在", stage_id: stageId });
        const entry = getStageEntry(st, stageId);
        const toGrant = [];
        const claimedNow = [];
        for (let idx = 1; idx <= Math.min(3, entry.pass_status); idx++) {
          if (entry.award_ids.includes(idx)) continue;
          const items = stageCfg.box_rewards[idx - 1] || [];
          toGrant.push(...items);
          claimedNow.push(idx);
        }
        if (claimedNow.length === 0) {
          return fillReply(protocol, 32419, { code: 0, msg: "暂无可领取奖励", stage_id: stageId });
        }
        grantItems(ctx, toGrant);
        entry.award_ids.push(...claimedNow);
        entry.award_ids.sort((a, b) => a - b);
        savePlayer(ctx);
        return fillReply(protocol, 32419, { code: 1, msg: "ok", stage_id: stageId });
      },
    },
    {
      id: 32420,
      status: "implemented",
      path: PATH,
      note: "扫荡已通关无尽秘境（扣体力发扫荡奖）",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        if (st.now_stage > 0) return fillReply(protocol, 32420, { code: 0, msg: "探索中无法扫荡" });
        const targetStage = st.last_max_stage > 0
          ? Math.max(cfg.initStageId, st.last_max_stage - cfg.maxReduceStage)
          : 0;
        if (!targetStage || !cfg.stages[targetStage]) {
          return fillReply(protocol, 32420, { code: 0, msg: "暂无可扫荡关卡" });
        }
        if (st.energy < cfg.rapidCost) return fillReply(protocol, 32420, { code: 0, msg: "体力不足" });
        st.energy -= cfg.rapidCost;
        grantItems(ctx, cfg.stages[targetStage].rapid_reward);
        savePlayer(ctx);
        return fillReply(protocol, 32420, { code: 1, msg: "ok" });
      },
    },
    {
      id: 32421,
      status: "implemented",
      path: PATH,
      note: "查询秘境侵蚀层数",
      fn: (ctx) => {
        const cfg = readWjmjCfg(ctx.config);
        const st = getWjmjState(ctx, cfg);
        return fillReply(protocol, 32421, { de_buff_num: st.de_buff_num });
      },
    },
  ];
}

export function registerWjmjJobs(scheduler, deps = {}) {
  if (!scheduler || typeof scheduler.registerJob !== "function") return;
  scheduler.registerJob("act-extra-b:wjmj-reset", {
    onDay: (tickCtx) => {
      const store = tickCtx.store || deps.store;
      const hub = tickCtx.hub || deps.hub;
      if (!store || !hub || typeof hub.forEachOnline !== "function") return;
      hub.forEachOnline((session) => {
        const st = session.player?.state?.activities?.extraB?.wjmj;
        if (!st || st.day === tickCtx.dayKey) return;
        st.day = tickCtx.dayKey;
        st.buy_times = 0;
        store.savePlayer(session.player);
      });
    },
    onWeek: (tickCtx) => {
      const store = tickCtx.store || deps.store;
      const config = tickCtx.config || deps.config;
      const hub = tickCtx.hub || deps.hub;
      if (!store || !hub || typeof hub.forEachOnline !== "function") return;
      const cfg = readWjmjCfg(config);
      const sec = tickCtx.nowSec || Math.floor(Date.now() / 1000);
      hub.forEachOnline((session) => {
        const st = session.player?.state?.activities?.extraB?.wjmj;
        if (!st) return;
        st.periodStart = sec;
        st.periodEnd = sec + PERIOD_SEC;
        if (st.stage > cfg.initStageId && st.last_max_stage < st.stage - 1) {
          st.last_max_stage = st.stage - 1;
        }
        store.savePlayer(session.player);
      });
    },
  });
}
