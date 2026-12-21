// 181xx 虚空秘境（xkmjctrl.ts）协议组。
//
// 状态全部位于 player.state.economy.mj。秘境楼层、当前事件、击杀进度、
// 任务进度、商店限购和日志都由这份状态推导，重启后保持一致。
import {
  getEconomy,
  parseGoods,
  goodsOut,
  payCosts,
  grantItems,
  safeInt,
  nowSec,
} from "./state.js";

const PATH = "systems/economy/mj.js";
const VALID_MJ_BOX_IDS = new Set([20300003, 20300004, 20300006, 20300007]);

function layerDefs(api) {
  const layers = api.secret()["3"] || {};
  return Object.keys(layers)
    .map((k) => ({ layer: Number(k), cfg: layers[k] }))
    .filter((x) => Number.isFinite(x.layer) && x.cfg)
    .sort((a, b) => a.layer - b.layer);
}

function layerCfg(api, layer) {
  const layers = api.secret()["3"] || {};
  return layers[String(layer)] || null;
}

function eventDefs(api, cycle, layer) {
  const ev = api.secret()["6"] || {};
  return Object.entries(ev)
    .filter(([, v]) => Number(v.cycle) === Number(cycle) && Number(v.l2a3yer) === Number(layer))
    .map(([k, v]) => ({
      cfgId: Number(k),
      type: Number(v.t2y3pe),
      name: String(v.n2a3me || ""),
    }))
    .sort((a, b) => a.type - b.type || a.cfgId - b.cfgId);
}

function layerState(mj, layer) {
  let st = mj.layerState[String(layer)];
  if (!st || typeof st !== "object") {
    st = { seq: 0, kills: {} };
    mj.layerState[String(layer)] = st;
  }
  if (!Number.isFinite(Number(st.seq))) st.seq = 0;
  if (!st.kills || typeof st.kills !== "object") st.kills = {};
  return st;
}

function currentEvent(api, mj) {
  const defs = eventDefs(api, mj.cycle, mj.layer);
  if (!defs.length) return null;
  const st = layerState(mj, mj.layer);
  const idx = ((Number(st.seq) || 0) % defs.length + defs.length) % defs.length;
  return { def: defs[idx], defs, st };
}

function normalizeEnergy(api, mj, nowS) {
  const base = api.secret()["1"] || {};
  const max = safeInt(base.energy_limit && base.energy_limit.v2a3lue, 30) || 30;
  const recover = safeInt(base.energy_recover_time && base.energy_recover_time.v2a3lue, 1800) || 1800;
  let changed = false;
  if (!Number.isFinite(Number(mj.energy))) {
    mj.energy = max;
    changed = true;
  }
  if (mj.energy > max) {
    mj.energy = max;
    changed = true;
  }
  if (mj.energy < max) {
    if (!Number.isFinite(Number(mj.energyEndTime)) || Number(mj.energyEndTime) <= 0) {
      mj.energyEndTime = nowS + recover;
      changed = true;
    } else if (nowS >= Number(mj.energyEndTime)) {
      const elapsed = nowS - Number(mj.energyEndTime);
      const gain = 1 + Math.floor(elapsed / recover);
      mj.energy = Math.min(max, mj.energy + gain);
      mj.energyEndTime = nowS + recover - (elapsed % recover);
      changed = true;
    }
  } else {
    const next = nowS + recover;
    if (!Number.isFinite(Number(mj.energyEndTime)) || Number(mj.energyEndTime) <= 0) {
      mj.energyEndTime = next;
      changed = true;
    }
  }
  return { max, recover, changed };
}

function ensureMj(api, ctx) {
  if (!ctx.player) return null;
  const { econ, dirty } = getEconomy(ctx.player, ctx.now);
  const mj = econ.mj;
  const nowS = nowSec(ctx);
  let changed = dirty;
  const energyInfo = normalizeEnergy(api, mj, nowS);
  if (energyInfo.changed) changed = true;
  if (!Number.isFinite(Number(mj.periodId))) {
    mj.periodId = 1;
    changed = true;
  }
  if (!Number.isFinite(Number(mj.cycle))) {
    mj.cycle = 1;
    changed = true;
  }
  if (!Number.isFinite(Number(mj.layer)) || !layerCfg(api, mj.layer)) {
    const layers = layerDefs(api);
    mj.layer = layers.length ? layers[0].layer : 1;
    changed = true;
  }
  if (!Number.isFinite(Number(mj.startTime))) {
    mj.startTime = nowS;
    mj.endTime = nowS + 7 * 86400;
    mj.adTime = 0;
    changed = true;
  }
  if (!Number.isFinite(Number(mj.endTime)) || Number(mj.endTime) <= nowS) {
    mj.cycle = (Number(mj.cycle) || 1) + 1;
    if (mj.cycle > 3) mj.cycle = 1;
    mj.startTime = nowS;
    mj.endTime = nowS + 7 * 86400;
    mj.layerState = {};
    mj.taskClaimed = [];
    changed = true;
  }
  if (!Number.isFinite(Number(mj.maxLayer))) {
    mj.maxLayer = mj.layer;
    changed = true;
  }
  if (Number(mj.layer) > Number(mj.maxLayer)) {
    mj.maxLayer = mj.layer;
    changed = true;
  }
  if (!Number.isFinite(Number(mj.energyEndTime))) {
    mj.energyEndTime = nowS + safeInt(api.secret()["1"]?.energy_recover_time?.v2a3lue, 1800);
    changed = true;
  }
  return { econ, mj, changed, nowS, energyInfo };
}

function giftCatalog(api) {
  const sa = api.secret();
  const shop = sa["10"] || {};
  const giftInfo = api.giftCfg().g2i3ftInfo || {};
  const infoKeys = Object.keys(giftInfo);
  const goodsData = api.itemCfg().g2o3odsData || {};
  const out = [];
  const ids = Object.keys(shop).sort((a, b) => Number(a) - Number(b));
  for (const rawId of ids) {
    const giftId = Number(rawId);
    if (!Number.isFinite(giftId) || giftId <= 0 || giftId > 32767) continue;
    const pos = Math.max(1, safeInt(shop[rawId] && shop[rawId].p2o3s, 1));
    let info = null;
    if (infoKeys.length) {
      info = giftInfo[infoKeys[giftId % infoKeys.length]];
    }
    const baseId = safeInt(info && (info.b2a3se_id ?? info.base_id), 1) || 1;
    const num = Math.max(1, safeInt(info && info.n2u3m, 1));
    const it = goodsData[String(baseId)] || {};
    const price = Math.min(2000, 50 * pos);
    out.push({
      gift_id: giftId,
      pos,
      limit: 1,
      charge_id: 0,
      icon: safeInt(it.i2c3on, 1) || 1,
      name: `${it.n2a3me ? String(it.n2a3me) : "秘境宝物"}礼包`,
      loss: [{ base_id: 20300001, num: price }],
      goods: [{ base_id: baseId, num }],
      show_price: price,
    });
  }
  return out;
}

function giftBought(mj, giftId) {
  return Math.max(0, safeInt(mj.giftCounts[String(giftId)], 0));
}

function merchantOffers(api, mj) {
  const cat = giftCatalog(api);
  const atLayer = cat.filter((g) => g.pos === Number(mj.layer));
  const chosen = (atLayer.length ? atLayer : cat).slice(0, 4);
  return chosen.map((g) => ({
    charge_id: g.charge_id,
    gift_id: g.gift_id,
    gift_name: g.name,
    reward: g.goods,
    loss: g.loss,
    left_count: Math.max(0, g.limit - giftBought(mj, g.gift_id)),
  }));
}

function monsterHp(type) {
  switch (type) {
    case 2:
      return 5000;
    case 3:
      return 50000;
    case 4:
      return 100000;
    default:
      return 1000;
  }
}

function eventReward(type) {
  if (type === 3) return [{ base_id: 20300001, num: 50 }, { base_id: 20300003, num: 1 }];
  if (type === 4) return [{ base_id: 20300001, num: 100 }, { base_id: 20300004, num: 1 }];
  if (type === 1 || type === 2) return [{ base_id: 20300001, num: 10 }];
  return [];
}

function buildEvent(api, ctx, mj, def) {
  const ev = {
    id: def.cfgId,
    cfg_id: def.cfgId,
    type: def.type,
    status: 1,
    mon_events: [],
    box_events: [],
    meet_events: [],
    shop_events: [],
  };
  if ([1, 2, 3, 4].includes(def.type)) {
    const hp = monsterHp(def.type);
    ev.mon_events.push({
      hp,
      max_hp: hp,
      cd_time: 0,
      fail: 0,
      player_id: ctx.player ? ctx.player.id : 0,
      server_id: 1,
      name: def.name,
      lev: safeInt(ctx.player && ctx.player.level, 1),
      show: [],
      fc: 0,
    });
  } else if (def.type === 5) {
    ev.meet_events.push({ id: def.cfgId });
  } else if (def.type === 6) {
    const base = api.secret()["1"] || {};
    const gold = safeInt(base.gold_box_id && base.gold_box_id.v2a3lue, 20300007);
    ev.box_events.push({ id: gold });
  } else if (def.type === 7) {
    ev.shop_events.push({
      list: merchantOffers(api, mj).map((o) => ({ gift_id: o.gift_id })),
    });
  }
  return ev;
}

function layerFin(api, mj, layer) {
  const defs = eventDefs(api, mj.cycle, layer);
  const st = layerState(mj, layer);
  const seen = new Set();
  const out = [];
  for (const d of defs) {
    if (seen.has(d.type)) continue;
    seen.add(d.type);
    out.push({ cfg_id: d.type, count: safeInt(st.kills[String(d.type)], 0) });
  }
  return out;
}

function pushLog(mj, msg, reward) {
  if (!Array.isArray(mj.logsAll)) mj.logsAll = [];
  const entry = { msg: String(msg).slice(0, 512), reward: reward || [] };
  mj.logsAll.push(entry);
  if (mj.logsAll.length > 50) mj.logsAll.splice(0, mj.logsAll.length - 50);
  if (!Array.isArray(mj.logs)) mj.logs = [];
  mj.logIndex = Math.max(1, safeInt(mj.logIndex, 1)) + 1;
  mj.logs.push({ index: mj.logIndex, msg: entry.msg });
  if (mj.logs.length > 20) mj.logs.splice(0, mj.logs.length - 20);
}

function taskProgress(mj, def) {
  const type = safeInt(def.t2y3pe, 0);
  if (type === 1) return Math.max(0, safeInt(mj.energySpent, 0));
  if (type === 5) return Math.max(0, safeInt(mj.chargePoints, 0));
  if (type === 7) return Math.max(0, safeInt(mj.energySpent, 0));
  return 0;
}

function taskDefs(api, periodId) {
  const conf = api.secret()["14"] || {};
  return Object.values(conf)
    .filter((v) => !periodId || Number(v.period_id) === Number(periodId))
    .map((v) => ({
      id: safeInt(v.t2a3sk_id, 0),
      def: v,
      target: safeInt(v.v2a3l, 0),
    }))
    .sort((a, b) => a.id - b.id);
}

function buildTasks(api, mj) {
  const claimed = new Set((mj.taskClaimed || []).map((x) => Number(x)));
  return taskDefs(api, mj.periodId).map((t) => {
    const value = Math.min(taskProgress(mj, t.def), t.target);
    const status = claimed.has(t.id) ? 2 : value >= t.target ? 1 : 0;
    return { id: t.id, value, target_value: t.target, status };
  });
}

function maxLayer(api) {
  const layers = layerDefs(api);
  return layers.length ? layers[layers.length - 1].layer : 1;
}

export function registerMj(dispatch, api) {
  const reg = (id, fn, note, status = "implemented") => dispatch.register(id, fn, { status, path: PATH, note });

  // 18101 活动状态
  reg(18101, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) {
      return {
        period_id: 0,
        cycle: 1,
        status: 0,
        ad_time: 0,
        start_time: 0,
        end_time: 0,
        layer: 0,
        layer_list: [],
      };
    }
    const { mj, nowS } = st;
    const layers = layerDefs(api).map((x) => {
      const entered = x.layer <= safeInt(mj.maxLayer, 1) ? 1 : 0;
      return {
        layer: x.layer,
        status: entered ? 1 : 0,
        enter: x.layer === safeInt(mj.layer, 1) ? 1 : 0,
        event_fin: layerFin(api, mj, x.layer),
      };
    });
    if (st.changed && ctx.player) ctx.store.savePlayer(ctx.player);
    return {
      period_id: safeInt(mj.periodId, 1),
      cycle: safeInt(mj.cycle, 1),
      status: nowS >= safeInt(mj.startTime, 0) && nowS <= safeInt(mj.endTime, 0) ? 1 : 0,
      ad_time: safeInt(mj.adTime, 0),
      start_time: safeInt(mj.startTime, nowS),
      end_time: safeInt(mj.endTime, nowS + 86400),
      layer: safeInt(mj.layer, 1),
      layer_list: layers,
    };
  }, "秘境活动状态；真实 state");

  // 18102 层详情
  reg(18102, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) {
      return {
        layer: 0,
        fc: 0,
        rank: 0,
        shield: 0,
        shield_max: 0,
        score: 0,
        energy: 0,
        energy_end_time: 0,
        left_aid_count: 0,
        event_list: [],
        dan_list: [],
        box_list: [],
        shop_list: [],
        core_score: 0,
      };
    }
    const { mj } = st;
    const cur = currentEvent(api, mj);
    const eventList = cur ? [buildEvent(api, ctx, mj, cur.def)] : [];
    const offers = cur && cur.def.type === 7
      ? merchantOffers(api, mj).map((o) => ({
          charge_id: o.charge_id,
          gift_id: o.gift_id,
          gift_name: o.gift_name,
          reward: o.reward,
          loss: o.loss,
          left_count: o.left_count,
        }))
      : [];
    if (st.changed && ctx.player) ctx.store.savePlayer(ctx.player);
    const score = safeInt(mj.score, 0) || safeInt(mj.playCount, 0) * 10;
    return {
      layer: safeInt(mj.layer, 1),
      fc: safeInt(ctx.player && ctx.player.fc, 0),
      rank: 1,
      shield: 0,
      shield_max: 0,
      score,
      energy: safeInt(mj.energy, 0),
      energy_end_time: safeInt(mj.energyEndTime, 0),
      left_aid_count: safeInt(api.secret()["1"]?.aid_limit?.v2a3lue, 10),
      event_list: eventList,
      dan_list: [],
      box_list: [],
      shop_list: offers,
      core_score: 0,
    };
  }, "秘境层详情；事件/体力/商店来自真实 state");

  // 18104 进入指定层
  reg(18104, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { code: 0, msg: "未进入角色", layer: 0 };
    const layer = Number(ctx.data.layer);
    const cfg = layerCfg(api, layer);
    if (!cfg) return { code: 0, msg: "层不存在", layer: safeInt(st.mj.layer, 1) };
    if (layer > maxLayer(api)) return { code: 0, msg: "层未开放", layer: safeInt(st.mj.layer, 1) };
    st.mj.layer = layer;
    if (layer > safeInt(st.mj.maxLayer, 1)) st.mj.maxLayer = layer;
    layerState(st.mj, layer);
    pushLog(st.mj, `进入第${layer}层「${cfg.n2a3me || ""}」`);
    ctx.store.savePlayer(ctx.player);
    return { code: 1, msg: "ok", layer };
  }, "进入秘境层，写 state");

  // 18105 消耗体力/切换事件
  reg(18105, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { code: 0, msg: "未进入角色" };
    const cfg = layerCfg(api, st.mj.layer) || {};
    const cost = Math.max(1, safeInt(cfg.energy, 1));
    if (safeInt(st.mj.energy, 0) < cost) return { code: 0, msg: "体力不足" };
    st.mj.energy -= cost;
    if (!Number.isFinite(Number(st.mj.energyEndTime)) || Number(st.mj.energyEndTime) <= st.nowS) {
      st.mj.energyEndTime = st.nowS + st.energyInfo.recover;
    }
    st.mj.energySpent = safeInt(st.mj.energySpent, 0) + cost;
    const ls = layerState(st.mj, st.mj.layer);
    ls.seq = safeInt(ls.seq, 0) + 1;
    pushLog(st.mj, `消耗${cost}点体力探索秘境`);
    ctx.store.savePlayer(ctx.player);
    return { code: 1, msg: "ok" };
  }, "秘境探索消费体力并推进事件");

  // 18106 个人战报标记
  reg(18106, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { list: [] };
    if (st.changed) ctx.store.savePlayer(ctx.player);
    return { list: st.mj.mysigns || [] };
  }, "个人秘境标记列表");

  // 18107 放置个人标记
  reg(18107, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { code: 0, msg: "未进入角色", pos: 0, event_id: 0 };
    const cur = currentEvent(api, st.mj);
    const eventId = Number(ctx.data.event_id);
    if (!cur || eventId !== cur.def.cfgId) {
      return { code: 0, msg: "事件不存在", pos: safeInt(ctx.data.pos, 0), event_id: eventId };
    }
    const pos = safeInt(ctx.data.pos, 0);
    const hp = monsterHp(cur.def.type);
    const entry = {
      pos,
      lock: 1,
      id: cur.def.cfgId,
      cfg_id: cur.def.cfgId,
      type: cur.def.type,
      status: 1,
      is_reward: 0,
      hp,
      max_hp: hp,
      name: cur.def.name,
      server_id: 1,
      lev: safeInt(ctx.player.level, 1),
      show: [],
      cd_time: 0,
    };
    st.mj.mysigns = (st.mj.mysigns || []).filter((x) => x && x.pos !== pos);
    st.mj.mysigns.push(entry);
    pushLog(st.mj, `放置标记：${cur.def.name}`);
    ctx.store.savePlayer(ctx.player);
    return { code: 1, msg: "ok", pos, event_id: eventId };
  }, "放置秘境事件标记");

  // 18108 事件动作（0 展示/1 结束）
  reg(18108, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { code: 0, msg: "未进入角色", event_id: 0, action: 0 };
    const cur = currentEvent(api, st.mj);
    const eventId = Number(ctx.data.event_id);
    const action = Number(ctx.data.action);
    if (!cur || eventId !== cur.def.cfgId) {
      return { code: 0, msg: "事件不存在", event_id: eventId, action };
    }
    if (action === 1) {
      const stLayer = layerState(st.mj, st.mj.layer);
      const typeKey = String(cur.def.type);
      stLayer.kills[typeKey] = safeInt(stLayer.kills[typeKey], 0) + 1;
      stLayer.seq = safeInt(stLayer.seq, 0) + 1;
      const reward = eventReward(cur.def.type);
      if (reward.length) grantItems(st.econ, reward);
      st.mj.playCount = safeInt(st.mj.playCount, 0) + 1;
      pushLog(st.mj, `完成事件：${cur.def.name}`, reward);
      ctx.store.savePlayer(ctx.player);
    }
    return { code: 1, msg: "ok", event_id: eventId, action };
  }, "完成秘境事件并写进度/奖励");

  // 18110 开启宝箱
  reg(18110, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { code: 0, msg: "未进入角色" };
    const cur = currentEvent(api, st.mj);
    if (!cur || cur.def.type !== 6) return { code: 0, msg: "当前没有宝箱事件" };
    const items = Array.isArray(ctx.data.items) ? ctx.data.items : [];
    if (!items.length) return { code: 0, msg: "缺少宝箱" };
    const costs = [];
    let paid = 0;
    for (const it of items) {
      const id = safeInt(it && it.base_id, 0);
      const num = safeInt(it && it.num, 0);
      if (id <= 0 || num <= 0 || num > 1000) return { code: 0, msg: "参数错误" };
      if (!VALID_MJ_BOX_IDS.has(id)) return { code: 0, msg: "无效的秘境宝箱道具" };
      costs.push({ base_id: id, num });
      paid += num;
    }
    if (paid > 1000) return { code: 0, msg: "单次开启数量过多" };
    if (!payCosts(st.econ, costs)) return { code: 0, msg: "宝箱数量不足" };
    const rewards = [
      { base_id: 20300001, num: 100 * paid },
      { base_id: 20110101, num: 50 * paid },
    ];
    const got = grantItems(st.econ, rewards);
    const ls = layerState(st.mj, st.mj.layer);
    ls.kills[String(cur.def.type)] = safeInt(ls.kills[String(cur.def.type)], 0) + 1;
    ls.seq = safeInt(ls.seq, 0) + 1;
    pushLog(st.mj, "开启秘境宝箱", got);
    ctx.store.savePlayer(ctx.player);
    ctx.send(18130, { items: got });
    return { code: 1, msg: "ok" };
  }, "开启宝箱；扣道具+加物品");

  // 18111 个人排行
  reg(18111, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { rank_list: [], pos: 0, score: 0 };
    if (st.changed) ctx.store.savePlayer(ctx.player);
    const mj = st.mj;
    const score = safeInt(mj.rankScore, 0) || safeInt(mj.playCount, 0) * 10;
    const p = ctx.player;
    return {
      rank_list: [{
        player_id: p ? p.id : 0,
        server_id: 1,
        name: p ? String(p.name || "玩家") : "",
        lev: safeInt(p && p.level, 1),
        show: [],
        score,
      }],
      pos: 1,
      score,
    };
  }, "个人秘境排行（本地单角色）");

  // 18113 攻击个人标记
  reg(18113, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { code: 0, msg: "未进入角色", pos: 0 };
    const pos = safeInt(ctx.data.pos, 0);
    st.mj.mysigns = (st.mj.mysigns || []).filter((x) => x && x.pos !== pos);
    pushLog(st.mj, "击败了个人标记");
    ctx.store.savePlayer(ctx.player);
    return { code: 1, msg: "ok", pos };
  }, "攻击个人秘境标记");

  // 18114 公会标记列表
  reg(18114, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { his_list: [], list: [] };
    if (st.changed) ctx.store.savePlayer(ctx.player);
    const list = st.mj.armysigns || [];
    return {
      his_list: list.filter((x) => x && x.sign === 1),
      list: list.filter((x) => x && x.sign === 2),
    };
  }, "公会秘境标记列表");

  // 18115 协助公会标记
  reg(18115, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { code: 0, msg: "未进入角色", player_id: 0, event_id: 0 };
    const eventId = safeInt(ctx.data.event_id, 0);
    const playerId = ctx.data.player_id || 0;
    pushLog(st.mj, "协助公会成员战斗");
    ctx.store.savePlayer(ctx.player);
    return { code: 1, msg: "ok", player_id: playerId, event_id: eventId };
  }, "协助公会标记");

  // 18116 道具补充体力
  reg(18116, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { code: 0, msg: "未进入角色" };
    const num = safeInt(ctx.data.num, 0);
    const max = st.energyInfo.max;
    const canAdd = Math.max(0, max - safeInt(st.mj.energy, 0));
    if (num <= 0 || canAdd <= 0) return { code: 0, msg: "体力已满或参数错误" };
    const base = api.secret()["1"] || {};
    const costOne = parseGoods(base.energy_loss && base.energy_loss.v2a3lue);
    if (!costOne.length) return { code: 0, msg: "缺少体力配置" };
    const add = Math.min(num, canAdd);
    const costs = costOne.map((c) => ({ base_id: c.base_id, num: c.num * add }));
    if (!payCosts(st.econ, costs)) return { code: 0, msg: "道具不足" };
    st.mj.energy += add;
    pushLog(st.mj, `使用道具补充${add}点体力`);
    ctx.store.savePlayer(ctx.player);
    return { code: 1, msg: "ok" };
  }, "道具补充体力；扣道具+加体力");

  // 18117 简短日志
  reg(18117, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { list: [] };
    if (st.changed) ctx.store.savePlayer(ctx.player);
    const logs = Array.isArray(st.mj.logs) ? st.mj.logs : [];
    return {
      list: logs.slice(-10).map((l, i) => ({
        index: safeInt(l.index, i + 1),
        msg: String(l.msg || ""),
      })),
    };
  }, "秘境简短日志列表");

  // 18118 完整日志
  reg(18118, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { list: [] };
    if (st.changed) ctx.store.savePlayer(ctx.player);
    const logs = Array.isArray(st.mj.logsAll) ? st.mj.logsAll : [];
    return {
      list: logs.slice(-30).map((l) => ({
        msg: String(l.msg || ""),
        reward: Array.isArray(l.reward) ? goodsOut(l.reward) : [],
      })),
    };
  }, "秘境完整日志列表");

  // 18119 攻击公会标记
  reg(18119, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { code: 0, msg: "未进入角色", player_id: 0, id: 0, from: 0 };
    const id = safeInt(ctx.data.id, 0);
    pushLog(st.mj, "攻击公会秘境标记");
    ctx.store.savePlayer(ctx.player);
    return {
      code: 1,
      msg: "ok",
      player_id: ctx.data.player_id || 0,
      id,
      from: safeInt(ctx.data.from, 0),
    };
  }, "攻击公会标记");

  // 18121 任务列表
  reg(18121, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { task_list: [] };
    if (st.changed) ctx.store.savePlayer(ctx.player);
    return { task_list: buildTasks(api, st.mj) };
  }, "秘境任务列表；进度来自 state");

  // 18122 领取任务奖励
  reg(18122, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { code: 0, msg: "未进入角色", task_id: safeInt(ctx.data.task_id, 0) };
    const taskId = safeInt(ctx.data.task_id, 0);
    const found = taskDefs(api, st.mj.periodId).find((t) => t.id === taskId);
    if (!found) return { code: 0, msg: "任务不存在", task_id: taskId };
    const claimed = new Set((st.mj.taskClaimed || []).map((x) => Number(x)));
    if (claimed.has(taskId)) return { code: 0, msg: "奖励已领取", task_id: taskId };
    const value = taskProgress(st.mj, found.def);
    if (value < found.target) return { code: 0, msg: "任务未完成", task_id: taskId };
    const reward = parseGoods(found.def.g2a3in);
    grantItems(st.econ, reward);
    st.mj.taskClaimed.push(taskId);
    pushLog(st.mj, `领取任务奖励：${found.def.d2e3sc || taskId}`, reward);
    ctx.store.savePlayer(ctx.player);
    return { code: 1, msg: "ok", task_id: taskId };
  }, "领取秘境任务奖励；写 state");

  // 18124 旅行商人购买（扣货币+加物品）
  reg(18124, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { code: 0, msg: "未进入角色", gift_id: safeInt(ctx.data.gift_id, 0) };
    const giftId = safeInt(ctx.data.gift_id, 0);
    const gift = giftCatalog(api).find((g) => g.gift_id === giftId);
    if (!gift) return { code: 0, msg: "商品不存在", gift_id: giftId };
    if (giftBought(st.mj, giftId) >= gift.limit) return { code: 0, msg: "今日已售罄", gift_id: giftId };
    if (!payCosts(st.econ, gift.loss)) return { code: 0, msg: "货币不足", gift_id: giftId };
    grantItems(st.econ, gift.goods);
    st.mj.giftCounts[String(giftId)] = giftBought(st.mj, giftId) + 1;
    pushLog(st.mj, `购买商店礼包：${gift.name}`, gift.goods);
    ctx.store.savePlayer(ctx.player);
    return { code: 1, msg: "ok", gift_id: giftId };
  }, "旅行商人购买；扣货币+加物品");

  // 18125 公会排行
  reg(18125, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { rank_list: [], pos: 0, score: 0 };
    if (st.changed) ctx.store.savePlayer(ctx.player);
    const score = safeInt(st.mj.guildScore, 0) || safeInt(st.mj.playCount, 0) * 10;
    return {
      rank_list: [{
        guild_id: 0,
        server_id: 1,
        name: "本地公会",
        flag: -1,
        score,
      }],
      pos: 1,
      score,
    };
  }, "公会秘境排行（本地）");

  // 18126 公会成员列表（只读 __xk_social_system__.xkSocialDb）
  reg(18126, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { members: [] };
    if (st.changed) ctx.store.savePlayer(ctx.player);
    const p = ctx.player;
    const pid = safeInt(p && p.id, 0);
    const socialAcc = ctx.store && typeof ctx.store.getAccount === "function"
      ? ctx.store.getAccount("__xk_social_system__")
      : null;
    const socialDb = socialAcc && socialAcc.xkSocialDb && typeof socialAcc.xkSocialDb === "object"
      ? socialAcc.xkSocialDb
      : null;
    const guilds = socialDb && socialDb.guilds && typeof socialDb.guilds === "object"
      ? socialDb.guilds
      : null;
    if (!guilds || pid <= 0) return { members: [] };

    const snapSelf = socialDb.players && socialDb.players[String(pid)];
    const hintedGid = safeInt(
      (p && p.guildId) ?? (p && p.state && p.state.social && p.state.social.guildId) ?? (snapSelf && snapSelf.guildId),
      0,
    );
    const hasMember = (g, id) => g && Array.isArray(g.members)
      && g.members.some((m) => m && typeof m === "object" && safeInt(m.playerId, 0) === id);

    let guild = null;
    if (hintedGid > 0 && hasMember(guilds[String(hintedGid)], pid)) {
      guild = guilds[String(hintedGid)];
    } else {
      for (const g of Object.values(guilds)) {
        if (hasMember(g, pid)) {
          guild = g;
          break;
        }
      }
    }
    if (!guild || !Array.isArray(guild.members)) return { members: [] };

    const toEpochSec = (v) => {
      const n = Number(v);
      if (!Number.isFinite(n) || n <= 0) return 0;
      return n >= 1e12 ? Math.floor(n / 1000) : Math.floor(n);
    };

    const members = [];
    for (const m of guild.members) {
      if (!m || typeof m !== "object") continue;
      const mpid = safeInt(m.playerId, 0);
      if (mpid <= 0) continue;
      const mp = ctx.store && typeof ctx.store.getPlayer === "function"
        ? ctx.store.getPlayer(mpid)
        : null;
      const snap = socialDb.players && socialDb.players[String(mpid)];
      const mMj = mp && mp.state && mp.state.economy && mp.state.economy.mj;
      const mScore = mMj
        ? (safeInt(mMj.guildScore, 0) || safeInt(mMj.playCount, 0) * 10)
        : 0;
      const post = Math.max(0, Math.min(255, safeInt(m.post, 0)));
      const weekVal = Math.max(0, safeInt(m.weekVal, 0));
      const rawFc = (mp && mp.state && mp.state.core && mp.state.core.f2c)
        ?? (snap && (snap.fc ?? snap.f2c))
        ?? 0;
      members.push({
        player_id: mpid,
        name: String((mp && mp.name) || (snap && (snap.name ?? snap.n2a3me)) || `玩家${mpid}`),
        sex: Math.max(0, Math.min(255, safeInt((mp && mp.sex) ?? (snap && (snap.sex ?? snap.s2e3x)) ?? 1, 1))),
        lev: Math.max(1, Math.min(65535, safeInt((mp && mp.level) ?? (snap && (snap.level ?? snap.l2e3vel)) ?? 1, 1))),
        post,
        enter_time: toEpochSec(m.joinTime),
        last_logout: toEpochSec((mp && mp.lastLoginAt) ?? (snap && (snap.lastLogin ?? snap.lastLoginAt)) ?? m.joinTime),
        status: 1,
        value: Math.max(0, safeInt(m.value, 0)),
        daily_value: Math.max(0, safeInt(m.dailyValue, 0)),
        fc: Math.max(0, safeInt(rawFc, 0)),
        active_lev: Math.max(0, Math.min(255, Math.floor(weekVal / 100))),
        show: [],
        officer: post >= 100 ? 1 : 0,
        score: Math.max(0, mScore),
      });
    }
    return { members };
  }, "公会成员列表（只读 xkSocialDb.guilds 匹配当前公会成员）");

  // 18127 充值补充体力（不接真实支付，本地成功）
  reg(18127, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { code: 0, msg: "未进入角色" };
    const num = safeInt(ctx.data.num, 0);
    if (num <= 0) return { code: 0, msg: "参数错误" };
    const cap = st.energyInfo.max;
    st.mj.energy = Math.min(cap, safeInt(st.mj.energy, 0) + num);
    st.mj.chargePoints = safeInt(st.mj.chargePoints, 0) + num;
    pushLog(st.mj, `本地充值补充${num}点体力`);
    ctx.store.savePlayer(ctx.player);
    return { code: 1, msg: "ok" };
  }, "本地充值补充体力（无真实支付校验，直接加体力）", "partial");

  // 18128 礼包商店列表
  reg(18128, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { list: [] };
    if (st.changed) ctx.store.savePlayer(ctx.player);
    const list = giftCatalog(api).map((g) => {
      const count = giftBought(st.mj, g.gift_id);
      return {
        gift_id: g.gift_id,
        limit: g.limit,
        charge_id: g.charge_id,
        icon: Math.max(-32768, Math.min(32767, safeInt(g.icon, 0))),
        name: g.name,
        loss: goodsOut(g.loss),
        goods: goodsOut(g.goods),
        count,
        show_price: g.show_price,
        is_buy: count < g.limit ? 1 : 0,
      };
    });
    return { list };
  }, "秘境礼包商店列表");

  // 18129 礼包购买
  reg(18129, async (ctx) => {
    const st = ensureMj(api, ctx);
    const giftId = safeInt(ctx.data.gift_id, 0);
    if (!st) return { code: 0, msg: "未进入角色", gift_id: giftId };
    const gift = giftCatalog(api).find((g) => g.gift_id === giftId);
    if (!gift) return { code: 0, msg: "商品不存在", gift_id: giftId };
    if (giftBought(st.mj, giftId) >= gift.limit) return { code: 0, msg: "今日已售罄", gift_id: giftId };
    if (!payCosts(st.econ, gift.loss)) return { code: 0, msg: "货币不足", gift_id: giftId };
    grantItems(st.econ, gift.goods);
    st.mj.giftCounts[String(giftId)] = giftBought(st.mj, giftId) + 1;
    pushLog(st.mj, `购买秘境礼包：${gift.name}`, gift.goods);
    ctx.store.savePlayer(ctx.player);
    return { code: 1, msg: "ok", gift_id: giftId };
  }, "购买秘境礼包；扣货币+加物品");

  // 18132 地图成员详情
  reg(18132, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { members: [] };
    if (st.changed) ctx.store.savePlayer(ctx.player);
    const p = ctx.player;
    return {
      members: p ? [{
        player_id: p.id,
        name: String(p.name || "玩家"),
        show: [],
        layer: safeInt(st.mj.layer, 1),
      }] : [],
    };
  }, "秘境地图成员（当前角色）");

  // 18134 排行展示（上期榜单；本地只有当前角色）
  reg(18134, async (ctx) => {
    const st = ensureMj(api, ctx);
    if (!st) return { list: [] };
    if (st.changed) ctx.store.savePlayer(ctx.player);
    const p = ctx.player;
    if (!p) return { list: [] };
    const score = safeInt(st.mj.rankScore, 0) || safeInt(st.mj.playCount, 0) * 10;
    const guildName = String(p.guildName || p.guild_name || "");
    return {
      list: [{
        type: 1,
        player_id: p.id,
        server_id: 1,
        name: String(p.name || "玩家"),
        lev: safeInt(p.level, 1),
        show: [],
        val: score,
        guild_name: guildName,
      }],
    };
  }, "秘境排行展示（当前角色真实数据）");
}
