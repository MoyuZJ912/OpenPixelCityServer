// 星境幻境 / 万魔绘卷（xkhjctrl.ts）36 条协议实现：18401–18447（exact manifest IDs）。
//
// 成功码约定（核对 xkhjctrl.ts）：
//   所有含 code 字段的协议均为 code = 1 成功，0 失败。
import {
  toNum,
  clampInt,
  nowSec,
  fillReply,
  grantItems,
  spendItems,
  savePlayer,
  safePlayerBrief,
} from "../ext-helpers.js";
import {
  ensureCore,
  addBagItem,
  findBagItem,
  removeBagItem,
  itemConfig,
  bagCount,
} from "../core/state.js";
import {
  DEFAULT_PATH,
  SEASON_SEC,
  hasOwn,
  isPlayerAlive,
  parseGoodsFlex,
  toBaseNumList,
  getDsCfg,
  validXkhjCycle,
  dsConst,
  dsConstRaw,
  buildShowStr,
  computePlayerFc,
  loadWorldDb,
  saveWorldDb,
  ensureXkhjState,
  computeMasterLevel,
  syncXkhjTasks,
  syncPlayerIndex,
  pushXkhjLog,
  addAdvExp,
  rollEquipExattr,
  sendPush,
} from "./core-shared.js";

// 服务端兜底礼包定义（demon_scroll_cfg["10"] 仅含 p2o3s，原服礼包价/奖励未随客户端下发）
const DEFAULT_ACTIVITY_GIFTS = [
  { gift_id: 1, limit: 5, charge_id: 0, icon: 1, name: "秋行体力包", loss: [{ id: 1, num: 100 }], goods: [{ id: 20300400, num: 5 }], show_price: 100 },
  { gift_id: 2, limit: 3, charge_id: 0, icon: 2, name: "枫种钥匙包", loss: [{ id: 1, num: 200 }], goods: [{ id: 20300403, num: 2 }, { id: 20300404, num: 1 }], show_price: 200 },
  { gift_id: 3, limit: 5, charge_id: 0, icon: 3, name: "灵矿补给包", loss: [{ id: 1, num: 150 }], goods: [{ id: 20300450, num: 30 }, { id: 20300453, num: 2 }], show_price: 150 },
  { gift_id: 4, limit: 2, charge_id: 0, icon: 4, name: "秋行徽章礼袋", loss: [{ id: 2, num: 50000 }], goods: [{ id: 20300401, num: 500 }], show_price: 50000 },
];

function buildMerchantOffers(config, xkhj) {
  const ds10Keys = Object.keys(getDsCfg(config)["10"] || {}).map((k) => toNum(k, 0)).filter((n) => n > 0).sort((a, b) => a - b);
  const baseIds = ds10Keys.slice(0, Math.max(3, dsConst(config, "shop_num", 3)));
  const templates = [
    { name: "体力补给", reward: [{ id: 20300400, num: 3 }], loss: [{ id: 1, num: 60 }], limit: 1 },
    { name: "基础灵矿箱", reward: [{ id: 20300450, num: 20 }], loss: [{ id: 20300401, num: 100 }], limit: 2 },
    { name: "枫种钥匙", reward: [{ id: 20300403, num: 1 }], loss: [{ id: 1, num: 80 }], limit: 1 },
  ];
  return templates.map((tpl, i) => ({
    charge_id: 0,
    gift_id: baseIds[i] || (11101 + i),
    gift_name: tpl.name,
    reward: tpl.reward,
    loss: tpl.loss,
    left_count: tpl.limit,
  }));
}

function buildLayerEventRows(config, cycle, layer) {
  const sheet6 = getDsCfg(config)["6"] || {};
  const matches = Object.entries(sheet6)
    .map(([k, row]) => ({ cfgId: toNum(k, 0), row }))
    .filter((x) => x.cfgId > 0 && x.row && toNum(x.row.cycle, 1) === cycle && toNum(x.row.l2a3yer, 1) === layer);
  if (matches.length > 0) return matches;
  return Object.entries(sheet6)
    .map(([k, row]) => ({ cfgId: toNum(k, 0), row }))
    .filter((x) => x.cfgId > 0 && x.row)
    .slice(0, 8);
}

function findMeetCfg(config, cycle, seed) {
  const sheet13 = getDsCfg(config)["13"] || {};
  const pool = Object.values(sheet13).filter((r) => r && toNum(r.cycle, 1) === cycle);
  const list = pool.length > 0 ? pool : Object.values(sheet13).filter(Boolean);
  if (list.length === 0) return null;
  return list[Math.abs(seed) % list.length];
}

function pickBuffCandidates(config, seed) {
  const sheet25 = getDsCfg(config)["25"] || {};
  const all = Object.keys(sheet25).map((k) => toNum(k, 0)).filter((n) => n > 0);
  if (all.length === 0) return [];
  const out = [];
  for (let i = 0; i < Math.min(3, all.length); i++) {
    out.push(all[(Math.abs(seed) + i * 3) % all.length]);
  }
  return [...new Set(out)];
}

function parseBuffCharges(row) {
  const tips = String(row?.t2i3ps || "");
  const m = tips.match(/持续\s*(\d+)\s*场/);
  return m ? clampInt(m[1], 1, 20) : 5;
}

function pickRandomEquipBase(config, crLev, seed) {
  const goods = itemConfig(config, 33200101) ? (config?.get?.("i4t5em_cfg")?.g2o3odsData || {}) : {};
  const targetLv = Math.max(1, Math.min(10, crLev));
  const candidates = Object.values(goods).filter(
    (it) => it && toNum(it.c2l3ass, 0) === 33 && toNum(it.l2e3v, 1) <= targetLv + 1,
  );
  if (candidates.length === 0) return 33200101;
  const pick = candidates[Math.abs(seed) % candidates.length];
  return toNum(pick.b2a3se_id, 33200101);
}

function getCrucibleOreSet(config) {
  const set = new Set();
  for (const g of parseGoodsFlex(dsConstRaw(config, "base_cost", "{20300450,10}"))) set.add(g.id);
  for (const g of parseGoodsFlex(dsConstRaw(config, "material", "{20300452,1},{20300453,1},{20300454,1},{20300455,1},{20300456,1}"))) set.add(g.id);
  return set;
}

function oreExpValue(itemId) {
  if (itemId === 20300450) return 50;
  if (itemId === 20300452) return 150;
  if (itemId === 20300453) return 300;
  if (itemId === 20300454) return 600;
  if (itemId === 20300455) return 1000;
  if (itemId === 20300456) return 1800;
  return 100;
}

function recordRewardsInState(ctx, xkhj, rewards) {
  const danCfg = getDsCfg(ctx.config)["4"] || {};
  const silverBox = dsConst(ctx.config, "silver_box_id", 20300406);
  const goldBox = dsConst(ctx.config, "gold_box_id", 20300407);
  const scoreId = dsConst(ctx.config, "score_id", 20300408);

  const granted = [];
  for (const r of rewards || []) {
    const id = toNum(r.id ?? r.base_id, 0);
    const num = toNum(r.num, 0);
    if (id <= 0 || num <= 0) continue;
    if (id === silverBox || id === goldBox) {
      xkhj.boxList[String(id)] = toNum(xkhj.boxList[String(id)], 0) + num;
    }
    if (danCfg[String(id)]) {
      xkhj.danList[String(id)] = toNum(xkhj.danList[String(id)], 0) + num;
    }
    if (id === scoreId) {
      xkhj.score = toNum(xkhj.score, 0) + num;
    }
    granted.push({ id, num });
  }
  if (granted.length > 0) grantItems(ctx, granted);
  return granted;
}

function buildEventPayload(ev) {
  if (!ev) return [];
  return [{
    id: ev.id,
    cfg_id: ev.cfgId,
    type: ev.type,
    status: ev.status,
    mon_events: Array.isArray(ev.monEvents) ? ev.monEvents : [],
    box_events: Array.isArray(ev.boxEvents) ? ev.boxEvents : [],
    meet_events: Array.isArray(ev.meetEvents) ? ev.meetEvents : [],
    shop_events: Array.isArray(ev.shopEvents) ? ev.shopEvents : [],
    buff_events: Array.isArray(ev.buffEvents) ? ev.buffEvents : [],
    equip_events: Array.isArray(ev.equipEvents) ? ev.equipEvents : [],
  }];
}

function build18402Payload(ctx, worldDb, xkhj) {
  const brief = safePlayerBrief(ctx.player);
  const fc = computePlayerFc(ctx.player, ctx.config);
  const sorted = Object.values(worldDb.playerIndex || {})
    .filter((p) => p && isPlayerAlive(ctx.store, p.playerId))
    .sort((a, b) => toNum(b.xkhjScore, 0) - toNum(a.xkhjScore, 0));
  const rankIdx = sorted.findIndex((p) => p.playerId === brief.id);
  const danList = Object.entries(xkhj.danList || {})
    .filter(([, n]) => toNum(n, 0) > 0)
    .map(([id, n]) => ({ base_id: toNum(id, 0), num: toNum(n, 0) }));
  const boxList = Object.entries(xkhj.boxList || {})
    .filter(([, n]) => toNum(n, 0) > 0)
    .map(([id, n]) => ({ base_id: toNum(id, 0), num: toNum(n, 0) }));
  const shopList = (xkhj.shopList || []).map((s) => ({
    charge_id: toNum(s.charge_id, 0),
    gift_id: toNum(s.gift_id, 0),
    gift_name: String(s.gift_name || ""),
    reward: toBaseNumList(s.reward),
    loss: toBaseNumList(s.loss),
    left_count: clampInt(s.left_count, 0, 255),
  }));
  const talentTree = Object.entries(xkhj.talentTree || {})
    .filter(([, lv]) => toNum(lv, 0) > 0)
    .map(([id, lv]) => ({ talent_id: toNum(id, 0), lev: clampInt(lv, 0, 127) }));

  return {
    layer: clampInt(xkhj.layer, 0, 127),
    fc,
    rank: rankIdx >= 0 ? clampInt(rankIdx + 1, 0, 32767) : 0,
    score: Math.max(0, toNum(xkhj.score, 0)),
    energy: clampInt(xkhj.energy, 0, 65535),
    energy_end_time: Math.max(0, toNum(xkhj.energyEndTime, 0)),
    left_aid_count: clampInt(xkhj.leftAidCount, 0, 255),
    event_list: buildEventPayload(xkhj.currentEvent),
    dan_list: danList,
    box_list: boxList,
    shop_list: shopList,
    adv_lev: clampInt(xkhj.advLev, 1, 65535),
    adv_exp: Math.max(0, toNum(xkhj.advExp, 0)),
    total_talent: clampInt(xkhj.totalTalent, 0, 65535),
    left_talent: clampInt(xkhj.leftTalent, 0, 65535),
    hero_lev: clampInt(xkhj.advLev, 1, 65535),
    talent_tree: talentTree,
    buffs: (xkhj.buffs || []).filter((b) => toNum(b.left, 0) > 0).map((b) => ({
      buff_id: toNum(b.buff_id, 0),
      left: clampInt(b.left, 0, 127),
    })),
    select_list: (xkhj.selectList || []).map((s) => ({
      id: toNum(s.id, 0),
      child_id: toNum(s.child_id, 0),
    })),
    select_buff: (xkhj.selectBuff || []).map((b) => ({ buff_id: toNum(b.buff_id, 0) })),
  };
}

function syncOwnSignsFromWorld(ctx, worldDb, xkhj) {
  const brief = safePlayerBrief(ctx.player);
  let changed = false;
  for (const slot of xkhj.signs || []) {
    if (!slot || slot.id === 0) continue;
    const aid = (worldDb.xkhjAidList || []).find((a) => a.playerId === brief.id && a.id === slot.id);
    if (!aid) continue;
    if (aid.hp !== slot.hp || aid.status !== slot.status) {
      slot.hp = aid.hp;
      slot.status = aid.status;
      changed = true;
    }
  }
  return changed;
}

function build18406Payload(xkhj) {
  return {
    list: (xkhj.signs || []).map((s) => ({
      pos: clampInt(s.pos, 1, 127),
      lock: clampInt(s.lock, 0, 1),
      id: toNum(s.id, 0),
      cfg_id: toNum(s.cfgId, 0),
      type: clampInt(s.type, 0, 127),
      status: clampInt(s.status, 0, 127),
      is_reward: clampInt(s.isReward, 0, 127),
      hp: Math.max(0, toNum(s.hp, 0)),
      max_hp: Math.max(0, toNum(s.maxHp, 0)),
      name: String(s.name || ""),
      server_id: toNum(s.serverId, 1),
      lev: clampInt(s.lev, 0, 65535),
      show: Array.isArray(s.show) ? s.show : [],
      cd_time: Math.max(0, toNum(s.cdTime, 0)),
    })),
  };
}

function build18441Payload(xkhj) {
  const posList = [];
  for (let pos = 1; pos <= 12; pos++) {
    const slot = xkhj.equips?.[String(pos)];
    if (!slot || !slot.baseId) continue;
    posList.push({
      pos,
      base_id: toNum(slot.baseId, 0),
      exattr: (slot.exattr || []).map((a) => ({ k: toNum(a.k, 0), v: toNum(a.v, 0) })),
    });
  }
  return { pos_list: posList, master_level: clampInt(xkhj.masterLevel, 0, 32767) };
}

function formatAidItem(a, viewerState = null, viewerPid = 0) {
  const aidKey = `${toNum(a.playerId, 0)}_${toNum(a.id, 0)}`;
  let isReward = 0;
  if (viewerState) {
    if (toNum(a.playerId, 0) === viewerPid && viewerPid > 0) {
      const ownSlot = (viewerState.signs || []).find((s) => s.id === a.id);
      isReward = ownSlot?.isReward ? 1 : (viewerState.aidedIds?.[aidKey] ? 1 : 0);
    } else {
      isReward = viewerState.aidedIds?.[aidKey] ? 1 : 0;
    }
  } else {
    isReward = clampInt(a.isReward, 0, 127);
  }
  return {
    player_id: toNum(a.playerId, 0),
    player_name: String(a.playerName || ""),
    id: toNum(a.id, 0),
    cfg_id: toNum(a.cfgId, 0),
    type: clampInt(a.type, 0, 127),
    status: clampInt(a.status, 0, 127),
    hp: Math.max(0, toNum(a.hp, 0)),
    max_hp: Math.max(0, toNum(a.maxHp, 0)),
    name: String(a.name || ""),
    is_reward: clampInt(isReward, 0, 127),
    server_id: toNum(a.serverId, 1),
    lev: clampInt(a.lev, 1, 65535),
    show: Array.isArray(a.show) ? a.show : [],
    cd_time: Math.max(0, toNum(a.cdTime, 0)),
  };
}

function build18421Payload(state) {
  const list = Object.values(state.tasks || {})
    .sort((a, b) => a.id - b.id)
    .map((t) => ({
      id: t.id,
      value: t.value,
      target_value: t.targetValue,
      status: t.status,
    }));
  return { task_list: list };
}

function maybeNotifyFc(ctx, protocol, state) {
  const newFc = computePlayerFc(ctx.player, ctx.config);
  if (newFc !== state.lastFc2) {
    state.lastFc1 = state.lastFc2;
    state.lastFc2 = newFc;
    sendPush(ctx, protocol, 18433, { fc1: state.lastFc1, fc2: state.lastFc2 });
  }
}

function updateLayerFin(xkhj, layer, cfgType) {
  const key = String(layer);
  if (!xkhj.layerList[key]) xkhj.layerList[key] = { layer, status: 1, enter: 1, eventFin: {} };
  const fin = xkhj.layerList[key].eventFin || (xkhj.layerList[key].eventFin = {});
  fin[String(cfgType)] = toNum(fin[String(cfgType)], 0) + 1;
}

export function buildXkhjHandlers(protocol) {
  const defs = [
    // 18401: 星境幻境活动总览
    {
      id: 18401,
      fn: async (ctx) => {
        const now = nowSec(ctx);
        const { acc, db } = loadWorldDb(ctx);
        const { state, changed } = ensureXkhjState(ctx, db);
        if (changed) savePlayer(ctx);
        saveWorldDb(ctx, acc);
        const layerList = Object.values(state.layerList || {})
          .sort((a, b) => a.layer - b.layer)
          .map((l) => ({
            layer: clampInt(l.layer, 1, 127),
            status: clampInt(l.status, 0, 127),
            enter: clampInt(l.enter, 0, 127),
            event_fin: Object.entries(l.eventFin || {}).map(([cfgId, cnt]) => ({
              cfg_id: clampInt(cfgId, 0, 127),
              count: clampInt(cnt, 0, 32767),
            })),
          }));
        const periodId = Math.max(1, Math.trunc(toNum(db.xkhjPeriod?.periodId, 1)));
        const cycle = validXkhjCycle(ctx.config, db.xkhjPeriod?.cycle);
        const rawStart = Math.trunc(toNum(db.xkhjPeriod?.startTime, 0));
        const startTime = rawStart > 0 ? rawStart : now;
        const rawEnd = Math.trunc(toNum(db.xkhjPeriod?.endTime, 0));
        const endTime = rawEnd > startTime ? rawEnd : startTime + SEASON_SEC;
        const diffDay = Math.max(1, Math.floor((now - startTime) / 86400) + 1);
        return fillReply(protocol, 18401, {
          period_id: periodId,
          cycle,
          status: 1,
          ad_time: startTime,
          start_time: startTime,
          end_time: endTime,
          layer: state.layer,
          layer_list: layerList,
          diff_day: diffDay,
        });
      },
    },

    // 18402: 当前层详情
    {
      id: 18402,
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { state, changed } = ensureXkhjState(ctx, db);
        if (changed) savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18402, build18402Payload(ctx, db, state));
      },
    },

    // 18404: 进入/切换层级
    {
      id: 18404,
      fn: async (ctx) => {
        const layer = toNum(ctx.data?.layer, 1);
        const useItem = toNum(ctx.data?.use_item, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const sheet3 = getDsCfg(ctx.config)["3"] || {};
        const layerCfg = hasOwn(sheet3, String(layer)) ? sheet3[String(layer)] : null;
        if (!layerCfg) {
          return fillReply(protocol, 18404, { code: 0, msg: "层级不存在", layer: state.layer });
        }

        // 若有物品解锁条件且指定使用道具，消耗道具
        const itemCond = parseGoodsFlex(layerCfg.item_cond || "");
        if (itemCond.length > 0 && useItem) {
          if (!spendItems(ctx, itemCond)) {
            return fillReply(protocol, 18404, { code: 0, msg: "解锁道具不足", layer: state.layer });
          }
        } else if (layer > 1 && layerCfg.mon_cond && typeof layerCfg.mon_cond === "object") {
          const prevLayer = toNum(layerCfg.mon_cond.l2a3yer, layer - 1);
          const needType = String(layerCfg.mon_cond.t2y3pe ?? "3");
          const needCount = toNum(layerCfg.mon_cond.c2o3unt, 1);
          const done = toNum(state.layerList[String(prevLayer)]?.eventFin?.[needType], 0);
          if (done < needCount && !state.layerList[String(layer)]?.enter) {
            return fillReply(protocol, 18404, {
              code: 0,
              msg: `需先击败${needCount}个${prevLayer}层BOSS`,
              layer: state.layer,
            });
          }
        }

        if (state.layer !== layer) {
          state.selectList = [];
          state.currentEvent = null;
          state.shopList = [];
        }
        state.layer = layer;
        if (!state.layerList[String(layer)]) {
          state.layerList[String(layer)] = { layer, status: 1, enter: 1, eventFin: {} };
        } else {
          state.layerList[String(layer)].enter = 1;
        }
        state.counters.layerUnlocked = Math.max(toNum(state.counters.layerUnlocked, 1), layer);
        const taskDone = syncXkhjTasks(state, ctx.player);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        if (taskDone) sendPush(ctx, protocol, 18423, {});
        return fillReply(protocol, 18404, { code: 1, msg: "ok", layer });
      },
    },

    // 18405: 探索生成候选事件
    {
      id: 18405,
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        if (state.layer <= 0) state.layer = 1;
        const layerCfg = getDsCfg(ctx.config)["3"]?.[String(state.layer)];
        const costEnergy = Math.max(1, toNum(layerCfg?.energy, 1));
        if (state.currentEvent && state.currentEvent.status === 1) {
          return fillReply(protocol, 18405, { code: 0, msg: "请先处理当前事件", select_list: state.selectList });
        }
        if (state.selectList.length > 0) {
          return fillReply(protocol, 18405, { code: 1, msg: "ok", select_list: state.selectList });
        }
        if (state.energy < costEnergy) {
          return fillReply(protocol, 18405, { code: 0, msg: "体力不足", select_list: [] });
        }

        state.energy -= costEnergy;
        state.counters.energySpent = toNum(state.counters.energySpent, 0) + costEnergy;
        const pool = buildLayerEventRows(ctx.config, state.cycle, state.layer);
        const seed = state.eventSeq++;
        const picks = [];
        for (let i = 0; i < Math.min(3, pool.length); i++) {
          const item = pool[(seed + i) % pool.length];
          let childId = 0;
          if (toNum(item.row?.t2y3pe, 0) === 5) {
            const meet = findMeetCfg(ctx.config, state.cycle, seed + i);
            childId = toNum(meet?.i2d, 0);
          }
          picks.push({ id: item.cfgId, child_id: childId });
        }
        state.selectList = picks;
        const taskDone = syncXkhjTasks(state, ctx.player);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        if (taskDone) sendPush(ctx, protocol, 18423, {});
        return fillReply(protocol, 18405, { code: 1, msg: "ok", select_list: picks });
      },
    },

    // 18406: 个人标记怪物槽位
    {
      id: 18406,
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        if (syncOwnSignsFromWorld(ctx, db, state)) savePlayer(ctx);
        return fillReply(protocol, 18406, build18406Payload(state));
      },
    },

    // 18407: 标记/替换怪物到槽位（并同步到军团助战列表）
    {
      id: 18407,
      fn: async (ctx) => {
        const pos = toNum(ctx.data?.pos, 1);
        const eventId = toNum(ctx.data?.event_id, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const slot = state.signs.find((s) => s.pos === pos);
        if (!slot) {
          return fillReply(protocol, 18407, { code: 0, msg: "标记槽位无效", pos, event_id: eventId });
        }
        const ev = state.currentEvent;
        if (!ev || ev.id !== eventId) {
          return fillReply(protocol, 18407, { code: 0, msg: "当前无可标记事件", pos, event_id: eventId });
        }
        if (![1, 2, 3, 4].includes(toNum(ev.type, 0))) {
          return fillReply(protocol, 18407, { code: 0, msg: "仅魔物事件可标记", pos, event_id: eventId });
        }
        const mon = ev.monEvents?.[0];
        const cfgRow = getDsCfg(ctx.config)["6"]?.[String(ev.cfgId)] || {};
        const brief = safePlayerBrief(ctx.player);
        const reward = parseGoodsFlex(cfgRow.rwd || "");
        const prevEventId = toNum(slot.id, 0);

        if (prevEventId > 0 && prevEventId !== ev.id) {
          db.xkhjAidList = db.xkhjAidList.filter((a) => !(a.playerId === brief.id && a.id === prevEventId));
        }

        slot.id = ev.id;
        slot.cfgId = ev.cfgId;
        slot.type = ev.type;
        slot.status = 0;
        slot.isReward = 0;
        slot.hp = toNum(mon?.hp, 10000);
        slot.maxHp = toNum(mon?.max_hp, 10000);
        slot.name = String(cfgRow.n2a3me || "魔物");
        slot.serverId = toNum(ctx.player.serverId, 1);
        slot.lev = brief.level;
        slot.show = buildShowStr(ctx.player);
        slot.cdTime = 0;
        slot.reward = reward;

        // 同步到全服/军团助战列表
        const existingIdx = db.xkhjAidList.findIndex((a) => a.playerId === brief.id && a.id === ev.id);
        const aidRecord = {
          playerId: brief.id,
          playerName: brief.name,
          id: ev.id,
          cfgId: ev.cfgId,
          type: ev.type,
          status: 0,
          hp: slot.hp,
          maxHp: slot.maxHp,
          name: slot.name,
          isReward: 0,
          serverId: slot.serverId,
          lev: slot.lev,
          show: slot.show,
          cdTime: 0,
          reward,
          helpers: [],
        };
        if (existingIdx >= 0) db.xkhjAidList[existingIdx] = aidRecord;
        else {
          db.xkhjAidList.unshift(aidRecord);
          if (db.xkhjAidList.length > 100) db.xkhjAidList.length = 100;
        }

        // 标记后释放当前探索位
        state.currentEvent = null;
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18407, { code: 1, msg: "ok", pos, event_id: eventId });
      },
    },

    // 18408: 执行/跳过当前事件
    {
      id: 18408,
      fn: async (ctx) => {
        const eventId = toNum(ctx.data?.event_id, 0);
        const action = toNum(ctx.data?.action, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const ev = state.currentEvent;
        if (!ev || (eventId > 0 && ev.id !== eventId)) {
          return fillReply(protocol, 18408, { code: 0, msg: "事件不存在", event_id: eventId, action });
        }

        if (action === 0) {
          state.currentEvent = null;
          state.shopList = [];
          savePlayer(ctx);
          saveWorldDb(ctx, acc);
          return fillReply(protocol, 18408, { code: 1, msg: "ok", event_id: ev.id, action });
        }

        const cfgRow = getDsCfg(ctx.config)["6"]?.[String(ev.cfgId)] || {};
        const brief = safePlayerBrief(ctx.player);
        const evType = toNum(ev.type, 1);

        if ([1, 2, 3, 4].includes(evType)) {
          const fc = computePlayerFc(ctx.player, ctx.config);
          const mon = ev.monEvents?.[0];
          const buffBonus = 1 + (state.buffs || []).filter((b) => b.left > 0).length * 0.1;
          const dmg = Math.max(1000, Math.floor(fc * buffBonus));
          const curHp = toNum(mon?.hp, 10000);
          const remain = Math.max(0, curHp - dmg);

          // 扣减增益剩余战斗次数
          for (const b of state.buffs) b.left = Math.max(0, toNum(b.left, 0) - 1);
          state.buffs = state.buffs.filter((b) => b.left > 0);

          if (remain > 0 && mon) {
            mon.hp = remain;
            mon.fail = toNum(mon.fail, 0) + 1;
            const lossExp = dsConst(ctx.config, "exp_battle_loss", 5);
            addAdvExp(ctx.config, state, lossExp);
            pushXkhjLog(db, state, `${brief.name}挑战${cfgRow.n2a3me || "魔物"}，造成${dmg}伤害`);
          } else {
            const rewards = recordRewardsInState(ctx, state, parseGoodsFlex(cfgRow.rwd || ""));
            const scoreGain = evType === 3 ? 120 : evType === 2 ? 60 : 30;
            state.score += scoreGain;
            state.counters.monKills = toNum(state.counters.monKills, 0) + 1;
            addAdvExp(ctx.config, state, evType === 3 ? 40 : 20);
            updateLayerFin(state, state.layer, evType);
            pushXkhjLog(db, state, `${brief.name}击败了${cfgRow.n2a3me || "魔物"}`, rewards);
            state.currentEvent = null;
          }
        } else if (evType === 5) {
          const meetId = toNum(ev.meetEvents?.[0]?.id, 0);
          const meetRow = getDsCfg(ctx.config)["13"]?.[String(meetId)];
          const rewards = recordRewardsInState(ctx, state, parseGoodsFlex(meetRow?.rwd || cfgRow.rwd || ""));
          addAdvExp(ctx.config, state, 15);
          pushXkhjLog(db, state, `${brief.name}完成了奇遇【${meetRow?.n2a3me || "神秘奇遇"}】`, rewards);
          state.currentEvent = null;
        } else if (evType === 6 || evType === 9) {
          const rewards = recordRewardsInState(ctx, state, parseGoodsFlex(cfgRow.rwd || ""));
          state.score += 20;
          addAdvExp(ctx.config, state, 15);
          pushXkhjLog(db, state, `${brief.name}收获了${cfgRow.n2a3me || "秘宝"}`, rewards);
          state.currentEvent = null;
        } else if (evType === 7) {
          const rewards = recordRewardsInState(ctx, state, parseGoodsFlex(cfgRow.rwd || ""));
          pushXkhjLog(db, state, `${brief.name}结束了旅行商人拜访`, rewards);
          state.shopList = [];
          state.currentEvent = null;
        } else if (evType === 8) {
          if (!Array.isArray(state.selectBuff) || state.selectBuff.length === 0) {
            const cands = pickBuffCandidates(ctx.config, ev.id);
            state.selectBuff = cands.map((id) => ({ buff_id: id }));
          }
          recordRewardsInState(ctx, state, parseGoodsFlex(cfgRow.rwd || ""));
          state.currentEvent = null;
        } else {
          state.currentEvent = null;
        }

        maybeNotifyFc(ctx, protocol, state);
        const taskDone = syncXkhjTasks(state, ctx.player);
        syncPlayerIndex(ctx, db, null, state);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        if (taskDone) sendPush(ctx, protocol, 18423, {});
        return fillReply(protocol, 18408, { code: 1, msg: "ok", event_id: ev.id, action });
      },
    },

    // 18410: 开启宝箱（两阶段原子校验：先聚合校验全部宝箱与钥匙，再扣除并发奖）
    {
      id: 18410,
      fn: async (ctx) => {
        const items = Array.isArray(ctx.data?.items) ? ctx.data.items : [];
        if (items.length === 0) {
          return fillReply(protocol, 18410, { code: 0, msg: "参数为空" });
        }
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const sheet11 = getDsCfg(ctx.config)["11"] || {};
        const sheet12 = getDsCfg(ctx.config)["12"] || {};
        const { core } = ensureCore(ctx.player, ctx.config);

        const boxNeeds = new Map();
        const keyNeeds = new Map();
        const plan = [];
        for (const it of items) {
          const boxId = toNum(it?.base_id, 0);
          const rawNum = toNum(it?.num, 0);
          const boxCfg = hasOwn(sheet11, String(boxId)) ? sheet11[String(boxId)] : null;
          if (!boxCfg || rawNum <= 0 || rawNum > 1000) {
            return fillReply(protocol, 18410, { code: 0, msg: "宝箱类型或数量无效" });
          }
          boxNeeds.set(boxId, (boxNeeds.get(boxId) || 0) + rawNum);
          for (const g of parseGoodsFlex(boxCfg.l2o3ss || "")) {
            keyNeeds.set(g.id, (keyNeeds.get(g.id) || 0) + g.num * rawNum);
          }
          plan.push({ boxId, num: rawNum, boxCfg });
        }

        for (const [boxId, need] of boxNeeds.entries()) {
          const ownedBox = Math.max(toNum(state.boxList[String(boxId)], 0), bagCount(core, boxId));
          if (ownedBox < need) {
            return fillReply(protocol, 18410, { code: 0, msg: "宝箱数量不足" });
          }
        }
        const aggKeys = [...keyNeeds.entries()].map(([id, num]) => ({ id, num }));
        if (aggKeys.length > 0 && !spendItems(ctx, aggKeys)) {
          return fillReply(protocol, 18410, { code: 0, msg: "钥匙不足" });
        }

        for (const { boxId, num, boxCfg } of plan) {
          const inBox = toNum(state.boxList[String(boxId)], 0);
          const inBag = bagCount(core, boxId);
          if (inBag >= num) {
            spendItems(ctx, [{ id: boxId, num }]);
            state.boxList[String(boxId)] = Math.max(0, inBox - num);
          } else {
            if (inBag > 0) spendItems(ctx, [{ id: boxId, num: inBag }]);
            state.boxList[String(boxId)] = Math.max(0, inBox - (num - inBag));
          }

          const rwdCfg = Object.values(sheet12).find(
            (r) => toNum(r?.box_id, 0) === boxId && toNum(r?.cycle, 1) === state.cycle,
          ) || Object.values(sheet12).find((r) => toNum(r?.box_id, 0) === boxId);
          const pool = parseGoodsFlex(rwdCfg?.r2e3ward_show || "");
          const granted = [];
          for (let i = 0; i < num && pool.length > 0; i++) {
            granted.push(pool[(state.eventSeq++ + i) % pool.length]);
          }
          if (granted.length > 0) recordRewardsInState(ctx, state, granted);
          pushXkhjLog(db, state, `开启了${boxCfg.n2a3me || "宝箱"}x${num}`, granted);
        }

        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18410, { code: 1, msg: "ok" });
      },
    },

    // 18411: 星境幻境排行榜
    {
      id: 18411,
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { state, changed } = ensureXkhjState(ctx, db);
        if (changed) savePlayer(ctx);
        saveWorldDb(ctx, acc);
        const brief = safePlayerBrief(ctx.player);
        const sorted = Object.values(db.playerIndex || {})
          .filter((p) => p && isPlayerAlive(ctx.store, p.playerId))
          .sort((a, b) => toNum(b.xkhjScore, 0) - toNum(a.xkhjScore, 0) || toNum(a.playerId, 0) - toNum(b.playerId, 0));
        const idx = sorted.findIndex((p) => p.playerId === brief.id);
        return fillReply(protocol, 18411, {
          rank_list: sorted.slice(0, 50).map((p) => ({
            player_id: p.playerId,
            server_id: p.serverId || 1,
            name: p.name,
            lev: p.lev || 1,
            show: Array.isArray(p.show) ? p.show : [],
            score: toNum(p.xkhjScore, 0),
          })),
          pos: idx >= 0 ? idx + 1 : 0,
          score: state.score,
        });
      },
    },

    // 18413: 领取个人标记怪物击败奖励（幂等）
    {
      id: 18413,
      fn: async (ctx) => {
        const pos = toNum(ctx.data?.pos, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        syncOwnSignsFromWorld(ctx, db, state);
        const slot = state.signs.find((s) => s.pos === pos);
        if (!slot || slot.id === 0) {
          return fillReply(protocol, 18413, { code: 0, msg: "槽位无记录", pos });
        }
        if (slot.isReward === 1) {
          return fillReply(protocol, 18413, { code: 0, msg: "奖励已领取", pos });
        }
        if (slot.status !== 1) {
          return fillReply(protocol, 18413, { code: 0, msg: "怪物尚未击败", pos });
        }
        if (Array.isArray(slot.reward) && slot.reward.length > 0) {
          recordRewardsInState(ctx, state, slot.reward);
        }
        slot.isReward = 1;
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18413, { code: 1, msg: "ok", pos });
      },
    },

    // 18414: 军团助战怪物列表（is_reward 按当前观察者独立计算）
    {
      id: 18414,
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const brief = safePlayerBrief(ctx.player);
        const alive = (db.xkhjAidList || []).filter((a) => a && isPlayerAlive(ctx.store, a.playerId));
        const hisList = alive.filter((a) => a.status === 1).slice(0, 30).map((a) => formatAidItem(a, state, brief.id));
        const list = alive.filter((a) => a.status === 0).slice(0, 30).map((a) => formatAidItem(a, state, brief.id));
        return fillReply(protocol, 18414, { his_list: hisList, list });
      },
    },

    // 18415: 协助击杀军团怪物 / 攻击本人标记怪物
    {
      id: 18415,
      fn: async (ctx) => {
        const targetPid = toNum(ctx.data?.player_id, 0);
        const eventId = toNum(ctx.data?.event_id, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const brief = safePlayerBrief(ctx.player);
        const isSelf = targetPid === brief.id;

        if (!isSelf && !isPlayerAlive(ctx.store, targetPid)) {
          return fillReply(protocol, 18415, { code: 0, msg: "助战目标已失效", player_id: targetPid, event_id: eventId });
        }
        const aid = db.xkhjAidList.find((a) => a && a.playerId === targetPid && a.id === eventId);
        if (!aid) {
          return fillReply(protocol, 18415, { code: 0, msg: "助战目标不存在", player_id: targetPid, event_id: eventId });
        }
        if (aid.status === 1) {
          return fillReply(protocol, 18415, { code: 0, msg: "该怪物已被击败", player_id: targetPid, event_id: eventId });
        }

        if (isSelf) {
          const energyCost = Math.max(0, dsConst(ctx.config, "energy_battle_lose", 1));
          if (state.energy < energyCost) {
            return fillReply(protocol, 18415, { code: 0, msg: "体力不足", player_id: targetPid, event_id: eventId });
          }
          state.energy -= energyCost;
          state.counters.energySpent = toNum(state.counters.energySpent, 0) + energyCost;
        } else {
          if (state.leftAidCount <= 0) {
            return fillReply(protocol, 18415, { code: 0, msg: "助战次数已用尽", player_id: targetPid, event_id: eventId });
          }
          state.leftAidCount -= 1;
        }

        if (!Array.isArray(aid.helpers)) aid.helpers = [];
        if (!aid.helpers.includes(brief.id)) aid.helpers.push(brief.id);

        const fc = computePlayerFc(ctx.player, ctx.config);
        aid.hp = Math.max(0, toNum(aid.hp, 10000) - Math.max(1000, fc));
        if (isSelf) {
          const ownSlot = state.signs.find((s) => s.id === eventId);
          if (ownSlot) ownSlot.hp = aid.hp;
        }
        if (aid.hp <= 0) {
          aid.status = 1;
          // 仅在攻击本人标记怪物时同步本人槽位，避免跨玩家 eventId 冲突
          if (isSelf) {
            const ownSlot = state.signs.find((s) => s.id === eventId);
            if (ownSlot) {
              ownSlot.hp = 0;
              ownSlot.status = 1;
            }
          }
          state.score += 30;
          state.counters.monKills = toNum(state.counters.monKills, 0) + 1;
          addAdvExp(ctx.config, state, 15);
          // 击败奖励统一由 18413（本人）/ 18419（军团助战）幂等领取，避免双倍发奖
        }
        const taskDone = syncXkhjTasks(state, ctx.player);
        syncPlayerIndex(ctx, db, null, state);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        if (taskDone) sendPush(ctx, protocol, 18423, {});
        return fillReply(protocol, 18415, { code: 1, msg: "ok", player_id: targetPid, event_id: eventId });
      },
    },

    // 18416: 使用体力道具补充体力
    {
      id: 18416,
      fn: async (ctx) => {
        const rawNum = toNum(ctx.data?.num, 1);
        if (rawNum <= 0) {
          return fillReply(protocol, 18416, { code: 0, msg: "数量无效" });
        }
        const num = clampInt(rawNum, 1, 1000);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const limit = dsConst(ctx.config, "energy_limit", 20);
        if (state.energy + num > limit) {
          return fillReply(protocol, 18416, { code: 0, msg: "超过体力上限" });
        }
        const costBase = parseGoodsFlex(dsConstRaw(ctx.config, "energy_loss", "{20300400,1}"));
        const cost = costBase.map((g) => ({ id: g.id, num: g.num * num }));
        if (cost.length > 0 && !spendItems(ctx, cost)) {
          return fillReply(protocol, 18416, { code: 0, msg: "体力道具不足" });
        }
        state.energy += num;
        if (state.energy >= limit) state.energyEndTime = 0;
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18416, { code: 1, msg: "ok" });
      },
    },

    // 18417: 简要动态日志
    {
      id: 18417,
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        return fillReply(protocol, 18417, {
          list: (state.logsSmall || []).map((l, i) => ({ index: i + 1, msg: String(l.msg || "") })),
        });
      },
    },

    // 18418: 完整活动日志
    {
      id: 18418,
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        return fillReply(protocol, 18418, {
          list: (state.logsAll || []).map((l) => ({ msg: String(l.msg || ""), reward: toBaseNumList(l.reward) })),
        });
      },
    },

    // 18419: 领取/确认军团助战奖励（按观察者独立幂等，避免全局状态污染与双倍发奖）
    {
      id: 18419,
      fn: async (ctx) => {
        const playerId = toNum(ctx.data?.player_id, 0);
        const id = toNum(ctx.data?.id, 0);
        const from = clampInt(ctx.data?.from, -128, 127);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const brief = safePlayerBrief(ctx.player);
        const aidKey = `${playerId}_${id}`;
        if (state.aidedIds[aidKey]) {
          return fillReply(protocol, 18419, { code: 0, msg: "奖励已领取", player_id: playerId, id, from });
        }
        const aid = db.xkhjAidList.find((a) => a && a.playerId === playerId && a.id === id);
        if (!aid || aid.status !== 1) {
          return fillReply(protocol, 18419, { code: 0, msg: "无可领奖励", player_id: playerId, id, from });
        }
        if (playerId === brief.id) {
          const ownSlot = state.signs.find((s) => s.id === id);
          if (ownSlot?.isReward === 1) {
            return fillReply(protocol, 18419, { code: 0, msg: "奖励已领取", player_id: playerId, id, from });
          }
          if (ownSlot) ownSlot.isReward = 1;
        } else if (!Array.isArray(aid.helpers) || !aid.helpers.includes(brief.id)) {
          return fillReply(protocol, 18419, { code: 0, msg: "未参与助战", player_id: playerId, id, from });
        }
        state.aidedIds[aidKey] = true;
        recordRewardsInState(ctx, state, aid.reward || [{ id: 20300401, num: 50 }]);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18419, { code: 1, msg: "ok", player_id: playerId, id, from });
      },
    },

    // 18421: 任务列表
    {
      id: 18421,
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { state, changed } = ensureXkhjState(ctx, db);
        if (changed) savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18421, build18421Payload(state));
      },
    },

    // 18422: 领取任务奖励（幂等）
    {
      id: 18422,
      fn: async (ctx) => {
        const taskId = toNum(ctx.data?.task_id, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        syncXkhjTasks(state, ctx.player);
        const task = hasOwn(state.tasks, String(taskId)) ? state.tasks[String(taskId)] : null;
        if (!task) {
          return fillReply(protocol, 18422, { code: 0, msg: "任务不存在", task_id: taskId });
        }
        if (task.status === 2) {
          return fillReply(protocol, 18422, { code: 0, msg: "奖励已领取", task_id: taskId });
        }
        if (task.status !== 1) {
          return fillReply(protocol, 18422, { code: 0, msg: "任务未达成", task_id: taskId });
        }
        const goods = parseGoodsFlex(task.gain || "");
        if (goods.length > 0) recordRewardsInState(ctx, state, goods);
        task.status = 2;
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18422, { code: 1, msg: "ok", task_id: taskId });
      },
    },

    // 18423: 任务状态刷新提醒应答（已接入 slg-core-tick 每日重置 hub 全服广播与实时任务完成推送）
    {
      id: 18423,
      status: "implemented",
      note: "已接入 slg-core-tick 每日重置 hub 广播、任务达成实时推送与 18421 主动同步",
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { state, changed } = ensureXkhjState(ctx, db);
        const taskDone = syncXkhjTasks(state, ctx.player);
        if (changed || taskDone) savePlayer(ctx);
        saveWorldDb(ctx, acc);
        if (Object.values(state.tasks || {}).some((t) => t && t.status === 1)) {
          sendPush(ctx, protocol, 18421, build18421Payload(state));
        }
        return fillReply(protocol, 18423, {});
      },
    },

    // 18424: 购买旅行商人商品
    {
      id: 18424,
      fn: async (ctx) => {
        const giftId = toNum(ctx.data?.gift_id, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const offer = (state.shopList || []).find((s) => toNum(s.gift_id, 0) === giftId);
        if (!offer) {
          return fillReply(protocol, 18424, { code: 0, msg: "商品不存在", gift_id: giftId });
        }
        if (toNum(offer.left_count, 0) <= 0) {
          return fillReply(protocol, 18424, { code: 0, msg: "已售罄", gift_id: giftId });
        }
        if (!spendItems(ctx, offer.loss || [])) {
          return fillReply(protocol, 18424, { code: 0, msg: "货币不足", gift_id: giftId });
        }
        offer.left_count -= 1;
        recordRewardsInState(ctx, state, offer.reward || []);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18424, { code: 1, msg: "ok", gift_id: giftId });
      },
    },

    // 18427: 消耗体力购买助战次数
    {
      id: 18427,
      fn: async (ctx) => {
        const rawNum = toNum(ctx.data?.num, 1);
        if (rawNum <= 0) {
          return fillReply(protocol, 18427, { code: 0, msg: "数量无效" });
        }
        const num = clampInt(rawNum, 1, 100);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const costPer = Math.max(1, dsConst(ctx.config, "buy_aid_energy", 1));
        const cost = num * costPer;
        if (state.energy < cost) {
          return fillReply(protocol, 18427, { code: 0, msg: "体力不足" });
        }
        state.energy -= cost;
        state.counters.energySpent = toNum(state.counters.energySpent, 0) + cost;
        state.leftAidCount += num;
        state.dailyAidBuyCount = toNum(state.dailyAidBuyCount, 0) + num;
        const taskDone = syncXkhjTasks(state, ctx.player);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        if (taskDone) sendPush(ctx, protocol, 18423, {});
        return fillReply(protocol, 18427, { code: 1, msg: "ok" });
      },
    },

    // 18428: 活动礼包列表（礼包价格/奖励使用服务端兜底定义）
    {
      id: 18428,
      status: "partial",
      note: "demon_scroll_cfg 表 10 不含售价/奖励，使用真实秋行道具构建服务端兜底礼包",
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const list = DEFAULT_ACTIVITY_GIFTS.map((g) => {
          const bought = toNum(state.giftPurchases[String(g.gift_id)], 0);
          return {
            gift_id: g.gift_id,
            limit: g.limit,
            charge_id: g.charge_id,
            icon: g.icon,
            name: g.name,
            loss: toBaseNumList(g.loss),
            goods: toBaseNumList(g.goods),
            count: clampInt(bought, 0, 127),
            show_price: g.show_price,
            is_buy: bought < g.limit ? 1 : 0,
          };
        });
        return fillReply(protocol, 18428, { list });
      },
    },

    // 18429: 购买活动礼包
    {
      id: 18429,
      fn: async (ctx) => {
        const giftId = toNum(ctx.data?.gift_id, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const gift = DEFAULT_ACTIVITY_GIFTS.find((g) => g.gift_id === giftId);
        if (!gift) {
          return fillReply(protocol, 18429, { code: 0, msg: "礼包不存在", gift_id: giftId });
        }
        const bought = toNum(state.giftPurchases[String(giftId)], 0);
        if (bought >= gift.limit) {
          return fillReply(protocol, 18429, { code: 0, msg: "已达限购上限", gift_id: giftId });
        }
        if (!spendItems(ctx, gift.loss)) {
          return fillReply(protocol, 18429, { code: 0, msg: "星钻或金币不足", gift_id: giftId });
        }
        state.giftPurchases[String(giftId)] = bought + 1;
        recordRewardsInState(ctx, state, gift.goods);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18429, { code: 1, msg: "ok", gift_id: giftId });
      },
    },

    // 18433: 战力变化查询/通知
    {
      id: 18433,
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const cur = computePlayerFc(ctx.player, ctx.config);
        return fillReply(protocol, 18433, { fc1: state.lastFc1 || cur, fc2: cur });
      },
    },

    // 18435: 升级天赋树节点
    {
      id: 18435,
      fn: async (ctx) => {
        const id = toNum(ctx.data?.id, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const sheet23 = getDsCfg(ctx.config)["23"] || {};
        const node = hasOwn(sheet23, String(id)) ? sheet23[String(id)] : null;
        if (!node) {
          return fillReply(protocol, 18435, { code: 0, msg: "天赋不存在", id, lev: 0 });
        }
        const curLv = toNum(state.talentTree[String(id)], 0);
        if (state.layer < toNum(node.l2a3yer, 1)) {
          return fillReply(protocol, 18435, { code: 0, msg: "需先解锁对应章节", id, lev: curLv });
        }
        const nodeRow = toNum(node.row, 1);
        const needPrev = Math.max(1, dsConst(ctx.config, "telnet_row_open_need", 1));
        if (nodeRow > 1) {
          let prevMax = 0;
          for (const [oid, orow] of Object.entries(sheet23)) {
            if (toNum(orow?.row, -1) === nodeRow - 1) {
              prevMax = Math.max(prevMax, toNum(state.talentTree[oid], 0));
            }
          }
          if (prevMax < needPrev) {
            return fillReply(protocol, 18435, { code: 0, msg: "前置天赋未解锁", id, lev: curLv });
          }
        }
        // 同排互斥检查
        if (curLv === 0) {
          for (const [oid, orow] of Object.entries(sheet23)) {
            if (toNum(oid, 0) !== id && toNum(orow?.row, -1) === nodeRow && toNum(state.talentTree[oid], 0) > 0) {
              return fillReply(protocol, 18435, { code: 0, msg: "同排仅可选择一项天赋", id, lev: curLv });
            }
          }
        }
        if (curLv >= toNum(node.l2i3mit, 1)) {
          return fillReply(protocol, 18435, { code: 0, msg: "天赋已满级", id, lev: curLv });
        }
        if (state.leftTalent <= 0) {
          return fillReply(protocol, 18435, { code: 0, msg: "天赋点不足", id, lev: curLv });
        }
        state.leftTalent -= 1;
        const nextLv = curLv + 1;
        state.talentTree[String(id)] = nextLv;
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18435, { code: 1, msg: "ok", id, lev: nextLv });
      },
    },

    // 18436: 保存玩法阵容并计算战力
    {
      id: 18436,
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const list = Array.isArray(ctx.data?.list) ? ctx.data.list : [];
        const trialList = Array.isArray(ctx.data?.trial_list) ? ctx.data.trial_list : [];
        const dsList = Array.isArray(ctx.data?.ds_list) ? ctx.data.ds_list : [];
        const fc = computePlayerFc(ctx.player, ctx.config);
        state.formation = { list, trialList, dsList, fc };
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18436, { fc });
      },
    },

    // 18438: 重置天赋树（返还全部天赋点，严格守恒 totalTalent）
    {
      id: 18438,
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        state.talentTree = {};
        state.leftTalent = Math.max(0, toNum(state.totalTalent, 0));
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18438, { left_talent: state.leftTalent, talent_tree: [] });
      },
    },

    // 18439: 从候选事件中选择一项激活
    {
      id: 18439,
      fn: async (ctx) => {
        const choiceId = toNum(ctx.data?.id, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        if (state.currentEvent && state.currentEvent.status === 1) {
          return fillReply(protocol, 18439, { code: 0, msg: "请先处理当前事件" });
        }
        const picked = (state.selectList || []).find((s) => toNum(s.id, 0) === choiceId);
        if (!picked) {
          return fillReply(protocol, 18439, { code: 0, msg: "选项无效" });
        }
        const cfgRow = getDsCfg(ctx.config)["6"]?.[String(choiceId)] || {};
        const evType = toNum(cfgRow.t2y3pe, 1);
        const evId = state.eventSeq++;
        const brief = safePlayerBrief(ctx.player);
        const baseHp = Math.max(5000, state.layer * 12000 * (evType === 3 ? 2 : 1));
        const ev = {
          id: evId,
          cfgId: choiceId,
          type: evType,
          status: 1,
          monEvents: [],
          boxEvents: [],
          meetEvents: [],
          shopEvents: [],
          buffEvents: [],
          equipEvents: [],
        };
        if ([1, 2, 3, 4].includes(evType)) {
          ev.monEvents = [{
            hp: baseHp,
            max_hp: baseHp,
            cd_time: 0,
            fail: 0,
            player_id: brief.id,
            server_id: toNum(ctx.player.serverId, 1),
            name: String(cfgRow.n2a3me || "魔物"),
            lev: brief.level,
            show: buildShowStr(ctx.player),
            fc: baseHp,
          }];
        } else if (evType === 5) {
          const meetId = toNum(picked.child_id, 0) || toNum(findMeetCfg(ctx.config, state.cycle, evId)?.i2d, 1101);
          ev.meetEvents = [{ id: meetId }];
        } else if (evType === 6) {
          ev.boxEvents = [{ id: dsConst(ctx.config, "silver_box_id", 20300406) }];
        } else if (evType === 7) {
          const offers = buildMerchantOffers(ctx.config, state);
          state.shopList = offers;
          ev.shopEvents = [{ list: offers.map((o) => ({ gift_id: o.gift_id })) }];
        } else if (evType === 8) {
          const cands = pickBuffCandidates(ctx.config, evId);
          state.selectBuff = cands.map((id) => ({ buff_id: id }));
          ev.buffEvents = [{ buff_ids: cands.map((id) => ({ buff_id: id })) }];
        } else if (evType === 9) {
          ev.equipEvents = [{ equip_ids: [{ equip_id: 20300450 }] }];
        }

        state.currentEvent = ev;
        state.selectList = [];
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18439, { code: 1, msg: "ok" });
      },
    },

    // 18440: 选择增益 buff（仅允许从当前待选增益中选择）
    {
      id: 18440,
      fn: async (ctx) => {
        const reqEventId = toNum(ctx.data?.id, 0);
        const buffId = toNum(ctx.data?.buff_id, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        if (reqEventId > 0 && state.currentEvent && state.currentEvent.id !== reqEventId) {
          return fillReply(protocol, 18440, { code: 0, msg: "事件不匹配" });
        }
        const candidates = Array.isArray(state.selectBuff) ? state.selectBuff : [];
        if (candidates.length === 0 || !candidates.some((b) => toNum(b.buff_id, 0) === buffId)) {
          return fillReply(protocol, 18440, { code: 0, msg: "当前无可选择的该增益" });
        }
        const sheet25 = getDsCfg(ctx.config)["25"] || {};
        const row = hasOwn(sheet25, String(buffId)) ? sheet25[String(buffId)] : null;
        if (!row) {
          return fillReply(protocol, 18440, { code: 0, msg: "增益不存在" });
        }
        const maxBuffs = Math.max(1, dsConst(ctx.config, "buff_max", 5));
        const charges = parseBuffCharges(row);
        const existing = state.buffs.find((b) => toNum(b.buff_id, 0) === buffId);
        if (existing) existing.left = charges;
        else {
          if (state.buffs.length >= maxBuffs) state.buffs.shift();
          state.buffs.push({ buff_id: buffId, left: charges });
        }
        state.selectBuff = [];
        if (state.currentEvent && state.currentEvent.type === 8) state.currentEvent = null;
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18440, { code: 1, msg: "ok" });
      },
    },

    // 18441: 装备穿戴与大师等级
    {
      id: 18441,
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        return fillReply(protocol, 18441, build18441Payload(state));
      },
    },

    // 18442: 穿戴或卸下装备（真实移入/移出 core.bag，防止背包满丢件）
    {
      id: 18442,
      fn: async (ctx) => {
        const pos = toNum(ctx.data?.pos, 0);
        const uid = toNum(ctx.data?.id, 0);
        if (pos < 1 || pos > 12) {
          return fillReply(protocol, 18442, { code: 0, msg: "槽位无效", pos, base_id: 0, exattr: [] });
        }
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const { core } = ensureCore(ctx.player, ctx.config);
        const key = String(pos);
        const prev = state.equips[key];

        if (uid === 0) {
          if (prev && prev.baseId) {
            const added = addBagItem(core, prev.baseId, 1, ctx.config, {
              forceNew: true,
              exattr: Array.isArray(prev.exattr) ? prev.exattr : [],
            });
            if (!added) {
              return fillReply(protocol, 18442, { code: 0, msg: "背包已满", pos, base_id: toNum(prev.baseId, 0), exattr: prev.exattr || [] });
            }
            state.equips[key] = null;
          }
          state.masterLevel = computeMasterLevel(ctx.config, state.equips);
          maybeNotifyFc(ctx, protocol, state);
          savePlayer(ctx);
          saveWorldDb(ctx, acc);
          return fillReply(protocol, 18442, { code: 1, msg: "ok", pos, base_id: 0, exattr: [] });
        }

        const bagItem = findBagItem(core, uid);
        if (!bagItem) {
          return fillReply(protocol, 18442, { code: 0, msg: "背包中未找到该装备", pos, base_id: 0, exattr: [] });
        }
        const cfg = itemConfig(ctx.config, bagItem.b2a3se_id);
        if (!cfg || toNum(cfg.c2l3ass, 0) !== 33 || toNum(cfg.s2u3bclass, 0) !== pos) {
          return fillReply(protocol, 18442, { code: 0, msg: "装备部位不匹配", pos, base_id: 0, exattr: [] });
        }

        const baseId = toNum(bagItem.b2a3se_id, 0);
        const exattr = Array.isArray(bagItem.e2x3attr) && bagItem.e2x3attr.length > 0
          ? bagItem.e2x3attr
          : rollEquipExattr(ctx.config, baseId);

        removeBagItem(core, uid, 1);
        if (prev && prev.baseId) {
          addBagItem(core, prev.baseId, 1, ctx.config, {
            forceNew: true,
            allowOverflow: true,
            exattr: Array.isArray(prev.exattr) ? prev.exattr : [],
          });
        }
        state.equips[key] = { baseId, uid, exattr };
        state.masterLevel = computeMasterLevel(ctx.config, state.equips);
        maybeNotifyFc(ctx, protocol, state);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18442, { code: 1, msg: "ok", pos, base_id: baseId, exattr });
      },
    },

    // 18443: 一键穿戴
    {
      id: 18443,
      fn: async (ctx) => {
        const posList = Array.isArray(ctx.data?.pos_list) ? ctx.data.pos_list : [];
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const { core } = ensureCore(ctx.player, ctx.config);
        let changed = 0;
        for (const entry of posList) {
          const pos = toNum(entry?.pos, 0);
          const uid = toNum(entry?.id, 0);
          if (pos < 1 || pos > 12 || uid <= 0) continue;
          const bagItem = findBagItem(core, uid);
          if (!bagItem) continue;
          const cfg = itemConfig(ctx.config, bagItem.b2a3se_id);
          if (!cfg || toNum(cfg.c2l3ass, 0) !== 33 || toNum(cfg.s2u3bclass, 0) !== pos) continue;
          const baseId = toNum(bagItem.b2a3se_id, 0);
          const exattr = Array.isArray(bagItem.e2x3attr) && bagItem.e2x3attr.length > 0
            ? bagItem.e2x3attr
            : rollEquipExattr(ctx.config, baseId);
          removeBagItem(core, uid, 1);
          const prev = state.equips[String(pos)];
          if (prev && prev.baseId) {
            addBagItem(core, prev.baseId, 1, ctx.config, {
              forceNew: true,
              allowOverflow: true,
              exattr: Array.isArray(prev.exattr) ? prev.exattr : [],
            });
          }
          state.equips[String(pos)] = { baseId, uid, exattr };
          changed++;
        }
        state.masterLevel = computeMasterLevel(ctx.config, state.equips);
        maybeNotifyFc(ctx, protocol, state);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        sendPush(ctx, protocol, 18441, build18441Payload(state));
        return fillReply(protocol, 18443, { code: changed > 0 ? 1 : 0, msg: changed > 0 ? "ok" : "无可穿戴装备" });
      },
    },

    // 18444: 一键卸下所有装备（先校验背包剩余容量）
    {
      id: 18444,
      fn: async (ctx) => {
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const { core } = ensureCore(ctx.player, ctx.config);
        let equippedCount = 0;
        for (let pos = 1; pos <= 12; pos++) {
          if (state.equips[String(pos)]?.baseId) equippedCount++;
        }
        if (equippedCount > 0 && core.bag.items.length + equippedCount > toNum(core.bag.capacity, 1000)) {
          return fillReply(protocol, 18444, { code: 0, msg: "背包空间不足" });
        }
        for (let pos = 1; pos <= 12; pos++) {
          const prev = state.equips[String(pos)];
          if (prev && prev.baseId) {
            addBagItem(core, prev.baseId, 1, ctx.config, {
              forceNew: true,
              exattr: Array.isArray(prev.exattr) ? prev.exattr : [],
            });
            state.equips[String(pos)] = null;
          }
        }
        state.masterLevel = 0;
        maybeNotifyFc(ctx, protocol, state);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        sendPush(ctx, protocol, 18441, build18441Payload(state));
        return fillReply(protocol, 18444, { code: 1, msg: "ok" });
      },
    },

    // 18445: 分解/熔炼装备（按 demon_scroll_cfg 表 31 返还灵矿）
    {
      id: 18445,
      fn: async (ctx) => {
        const itemList = Array.isArray(ctx.data?.item_list) ? ctx.data.item_list : [];
        if (itemList.length === 0) {
          return fillReply(protocol, 18445, { code: 0, msg: "请选择要分解的装备" });
        }
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const { core } = ensureCore(ctx.player, ctx.config);
        const sheet31 = getDsCfg(ctx.config)["31"] || {};
        const rewardMap = new Map();
        let melted = 0;

        for (const it of itemList) {
          const uid = toNum(it?.id, 0);
          const bagItem = findBagItem(core, uid);
          if (!bagItem) continue;
          const cfg = itemConfig(ctx.config, bagItem.b2a3se_id);
          if (!cfg || toNum(cfg.c2l3ass, 0) !== 33) continue;
          const color = toNum(cfg.c2o3lor, 2);
          const gainRow = sheet31[String(color)];
          const goods = parseGoodsFlex(gainRow?.g2a3in || "{20300450,1}");
          removeBagItem(core, uid, 1);
          for (const g of goods) rewardMap.set(g.id, (rewardMap.get(g.id) || 0) + g.num);
          melted++;
        }

        if (melted === 0) {
          return fillReply(protocol, 18445, { code: 0, msg: "没有可分解的幻境装备" });
        }
        const rewards = [...rewardMap.entries()].map(([id, num]) => ({ id, num }));
        grantItems(ctx, rewards);
        state.counters.meltCount = toNum(state.counters.meltCount, 0) + melted;
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        return fillReply(protocol, 18445, { code: 1, msg: "ok" });
      },
    },

    // 18446: 熔炉等级与经验
    {
      id: 18446,
      fn: async (ctx) => {
        const { db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        return fillReply(protocol, 18446, {
          lev: clampInt(state.crLev, 1, 32767),
          exp: Math.max(0, toNum(state.crExp, 0)),
        });
      },
    },

    // 18447: 投入灵矿铸造装备并提升熔炉经验（先校验背包容量再扣费）
    {
      id: 18447,
      fn: async (ctx) => {
        const itemBid = toNum(ctx.data?.item_bid, 0);
        const { acc, db } = loadWorldDb(ctx);
        const { state } = ensureXkhjState(ctx, db);
        const oreSet = getCrucibleOreSet(ctx.config);
        if (!oreSet.has(itemBid)) {
          return fillReply(protocol, 18447, { code: 0, msg: "投入材料无效" });
        }
        const { core } = ensureCore(ctx.player, ctx.config);
        if (core.bag.items.length >= toNum(core.bag.capacity, 1000)) {
          return fillReply(protocol, 18447, { code: 0, msg: "背包已满" });
        }
        const baseCost = parseGoodsFlex(dsConstRaw(ctx.config, "base_cost", "{20300450,10}"));
        const costList = itemBid === (baseCost[0]?.id ?? 20300450)
          ? baseCost
          : [...baseCost, { id: itemBid, num: 1 }];
        if (!spendItems(ctx, costList)) {
          return fillReply(protocol, 18447, { code: 0, msg: "灵矿不足" });
        }

        const maxCr = dsConst(ctx.config, "max_crucible_level", 20);
        const sheet27 = getDsCfg(ctx.config)["27"] || {};
        state.crExp = toNum(state.crExp, 0) + oreExpValue(itemBid);
        while (state.crLev < maxCr) {
          const need = toNum(sheet27[String(state.crLev)]?.e2x3p, 0);
          if (need <= 0 || state.crExp < need) break;
          state.crExp -= need;
          state.crLev += 1;
        }
        const eqBaseId = pickRandomEquipBase(ctx.config, state.crLev, state.eventSeq++);
        const exattr = rollEquipExattr(ctx.config, eqBaseId);
        addBagItem(core, eqBaseId, 1, ctx.config, { forceNew: true, exattr });

        maybeNotifyFc(ctx, protocol, state);
        const taskDone = syncXkhjTasks(state, ctx.player);
        savePlayer(ctx);
        saveWorldDb(ctx, acc);
        sendPush(ctx, protocol, 18446, { lev: state.crLev, exp: state.crExp });
        if (taskDone) sendPush(ctx, protocol, 18423, {});
        return fillReply(protocol, 18447, { code: 1, msg: "ok" });
      },
    },
  ];

  return defs.map((d) => ({ ...d, path: DEFAULT_PATH }));
}
