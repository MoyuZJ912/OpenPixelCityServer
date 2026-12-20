// Activities Extra Batch B — 补齐 7 个未注册的 235xx 协议：
//   - 23520, 23521: xkclmtczctrl.ts（限时连充礼包，真实客户端调用 + yy_acc_gift_cfg + 只读桥接 economy.recharge.purchased）
//   - 23510: 活动排行榜查询（当前客户端包 index.71f58.js 无 bc1ToSer/bc1ZcNet 调用，但有完整 c1tos2/s1toc2 schema）
//   - 23511, 23512, 23513: 活动奖池抽奖与任务（当前客户端包无 bc1ToSer/bc1ZcNet 调用，按 c1tos2/s1toc2 schema 与可匹配配置/默认奖池实现，诚实标记 partial）
//   - 23550: 活动确认回执（当前客户端包无 bc1ToSer/bc1ZcNet 调用，持久化确认时间戳并回显 activity_id）
import {
  toNum,
  clampInt,
  fillReply,
  nowMs,
  nowSec,
  getBucket,
  savePlayer,
  loadGlobalDb,
  saveGlobalDb,
  readConfig,
  parseGoodsStr,
  grantItems,
  spendItems,
  safePlayerBrief,
} from "../ext-helpers.js";

const SYS_UID = "__xk_act_extra_b_system__";
const DB_FIELD = "actExtraBDb";
const PATH = "systems/activities/act-extra-b.js";
const RANK_LIMIT = 50;

const DEFAULT_ONE_LOSS = [{ id: 1, num: 50 }];
const DEFAULT_TEN_LOSS = [{ id: 1, num: 450 }];
const DEFAULT_POOL_TEMPLATE = [
  { pos: 1, type: 1, show_gain: [{ base_id: 20210100, num: 2 }], number: 1 },
  { pos: 2, type: 2, show_gain: [{ base_id: 1, num: 100 }], number: 3 },
  { pos: 3, type: 2, show_gain: [{ base_id: 2, num: 50000 }], number: 5 },
  { pos: 4, type: 2, show_gain: [{ base_id: 3, num: 50000 }], number: 5 },
  { pos: 5, type: 2, show_gain: [{ base_id: 20110201, num: 20 }], number: 4 },
  { pos: 6, type: 2, show_gain: [{ base_id: 20110104, num: 2 }], number: 4 },
  { pos: 7, type: 2, show_gain: [{ base_id: 20130100, num: 2 }], number: 4 },
  { pos: 8, type: 2, show_gain: [{ base_id: 30110101, num: 1 }], number: 3 },
];
const DEFAULT_TASKS = [
  { task_id: 1, limit: 1, task_gain: [{ base_id: 1, num: 60 }], desc: "累计参与1次", link: 0 },
  { task_id: 2, limit: 5, task_gain: [{ base_id: 20210100, num: 1 }], desc: "累计参与5次", link: 0 },
  { task_id: 3, limit: 10, task_gain: [{ base_id: 20210100, num: 2 }], desc: "累计参与10次", link: 0 },
];

function getShowNums(player) {
  const shows = player?.state?.core?.profile?.shows;
  if (!Array.isArray(shows)) return [];
  return shows
    .map((s) => ({ key: clampInt(s?.k2e3y ?? s?.key, 0, 32767), val: clampInt(s?.v2a3l ?? s?.val, 0, 4294967295) }))
    .filter((s) => s.key > 0);
}

function readLmtCzRows(config, activityId) {
  const actId = toNum(activityId, 0);
  if (actId <= 0) return [];
  const cfg = readConfig(config, "yy_acc_gift_cfg") || {};
  const s1 = cfg["1"] || {};
  const s2 = cfg["2"] || {};
  const allRows = Object.entries(s1)
    .map(([k, r]) => ({
      gift_id: toNum(r?.i2d ?? k, 0),
      activity_id: toNum(r?.a2c3tivity_id, 0),
      charge_id: toNum(r?.c2h3arge_id, 0),
      gain: parseGoodsStr(r?.g2a3in),
    }))
    .filter((r) => r.gift_id > 0)
    .sort((a, b) => a.gift_id - b.gift_id);
  const exact = allRows.filter((r) => r.activity_id === actId);
  if (exact.length > 0) return exact;
  if (s2[String(actId)]) return allRows;
  return [];
}

function getLmtCzBucket(player, activityId) {
  const extraB = getBucket(player, "activities", "extraB", () => ({}));
  if (!extraB.lmtcz || typeof extraB.lmtcz !== "object") extraB.lmtcz = {};
  const key = String(activityId);
  let dirty = false;
  if (!extraB.lmtcz[key] || typeof extraB.lmtcz[key] !== "object") {
    extraB.lmtcz[key] = { claimed: [], granted: [] };
    dirty = true;
  }
  const st = extraB.lmtcz[key];
  if (!Array.isArray(st.claimed)) { st.claimed = []; dirty = true; }
  if (!Array.isArray(st.granted)) { st.granted = []; dirty = true; }
  return { st, dirty };
}

function syncLmtCzList(ctx, activityId) {
  const rows = readLmtCzRows(ctx.config, activityId);
  if (rows.length === 0) return { rows: [], list: [], st: null, dirty: false };
  const { st, dirty: initDirty } = getLmtCzBucket(ctx.player, activityId);
  let dirty = initDirty;
  const purchased = ctx.player?.state?.economy?.recharge?.purchased;
  const pMap = purchased && typeof purchased === "object" ? purchased : {};

  const list = [];
  let prevDone = true;
  for (const row of rows) {
    const type = row.charge_id > 0 ? 1 : 2;
    const isClaimed = st.claimed.includes(row.gift_id);
    const isPaid = type === 1 && toNum(pMap[String(row.charge_id)], 0) > 0;
    let status = 0;

    if (isPaid && !st.granted.includes(row.gift_id)) {
      grantItems(ctx, row.gain);
      st.granted.push(row.gift_id);
      dirty = true;
    }
    if (isClaimed || isPaid) {
      status = 2;
      if (isPaid && !isClaimed) {
        st.claimed.push(row.gift_id);
        st.claimed.sort((a, b) => a - b);
        dirty = true;
      }
    } else if (prevDone) {
      status = 1;
    } else {
      status = 0;
    }
    prevDone = status === 2;
    list.push({
      gift_id: row.gift_id,
      type,
      charge_id: row.charge_id,
      status,
      gain: row.gain.map((g) => ({ base_id: g.id, num: g.num })),
    });
  }
  return { rows, list, st, dirty };
}

function ensureActRankDb(store, activityId) {
  const { acc, db } = loadGlobalDb(store, SYS_UID, DB_FIELD, () => ({}));
  if (!db.actRank || typeof db.actRank !== "object") db.actRank = {};
  const key = String(activityId);
  if (!db.actRank[key] || typeof db.actRank[key] !== "object") db.actRank[key] = {};
  return { acc, bucket: db.actRank[key] };
}

function upsertActRankScore(store, player, activityId, val, ms) {
  const actId = toNum(activityId, 0);
  const brief = safePlayerBrief(player);
  if (actId <= 0 || brief.id <= 0 || val <= 0) return;
  const { acc, bucket } = ensureActRankDb(store, actId);
  const pid = String(brief.id);
  const prev = bucket[pid];
  bucket[pid] = {
    id: brief.id,
    name: brief.name,
    server_id: Math.max(1, toNum(player?.state?.core?.serverId ?? player?.state?.core?.profile?.s2r3v_id, 1)),
    level: brief.level,
    show: getShowNums(player),
    officer: clampInt(toNum(player?.state?.core?.profile?.officer, 0), -128, 127),
    fc: brief.fc,
    val: Math.max(toNum(prev?.val, 0), toNum(val, 0)),
    updatedAt: ms,
  };
  saveGlobalDb(store, acc);
}

function resolvePoolCosts(config, activityId) {
  const actId = toNum(activityId, 0);
  for (const cfgName of ["yy_without_turn_cfg", "yy_star_turn_cfg"]) {
    const cfg = readConfig(config, cfgName);
    const s2 = cfg?.["2"];
    if (!s2 || typeof s2 !== "object") continue;
    for (const row of Object.values(s2)) {
      if (row && toNum(row.a2c3t_id, 0) === actId) {
        const one = parseGoodsStr(row.c2o3st);
        const ten = parseGoodsStr(row.m2a3ny_cost);
        if (one.length > 0 && ten.length > 0) {
          return { oneLoss: one, tenLoss: ten };
        }
      }
    }
  }
  return { oneLoss: DEFAULT_ONE_LOSS, tenLoss: DEFAULT_TEN_LOSS };
}

function cloneDefaultPool() {
  return DEFAULT_POOL_TEMPLATE.map((slot) => ({
    pos: slot.pos,
    type: slot.type,
    show_gain: slot.show_gain.map((g) => ({ base_id: g.base_id, num: g.num })),
    number: slot.number,
  }));
}

function getPoolActState(player, activityId) {
  const extraB = getBucket(player, "activities", "extraB", () => ({}));
  if (!extraB.poolAct || typeof extraB.poolAct !== "object") extraB.poolAct = {};
  const key = String(activityId);
  let dirty = false;
  if (!extraB.poolAct[key] || typeof extraB.poolAct[key] !== "object") {
    extraB.poolAct[key] = {
      times: 0,
      last_pos: 0,
      cursor: 0,
      pool: cloneDefaultPool(),
      claimed_tasks: [],
    };
    dirty = true;
  }
  const st = extraB.poolAct[key];
  if (!Array.isArray(st.pool) || st.pool.length === 0) {
    st.pool = cloneDefaultPool();
    dirty = true;
  }
  if (!Array.isArray(st.claimed_tasks)) {
    st.claimed_tasks = [];
    dirty = true;
  }
  return { st, dirty };
}

function buildTaskList(st) {
  return DEFAULT_TASKS.map((t) => ({
    task_id: t.task_id,
    val: clampInt(st.times, 0, t.limit),
    limit: t.limit,
    done: st.claimed_tasks.includes(t.task_id) ? 2 : (st.times >= t.limit ? 1 : 0),
    task_gain: t.task_gain,
    desc: t.desc,
    link: t.link,
  }));
}

export function buildMissingHandlers(protocol) {
  return [
    {
      id: 23510,
      status: "implemented",
      path: PATH,
      note: "活动排行榜查询（当前客户端包无 bc1ToSer 调用，按 c1tos2/s1toc2 schema 与全局榜实现）",
      fn: (ctx) => {
        const activityId = toNum(ctx.data?.activity_id, 0);
        if (activityId <= 0) {
          return fillReply(protocol, 23510, { activity_id: 0, list: [], self_rank: 0, self_val: 0 });
        }
        const { bucket } = ensureActRankDb(ctx.store, activityId);
        const rows = Object.values(bucket)
          .filter((r) => r && toNum(r.val, 0) > 0)
          .sort((a, b) => toNum(b.val, 0) - toNum(a.val, 0) || toNum(a.updatedAt, 0) - toNum(b.updatedAt, 0));
        const myId = toNum(ctx.player?.id, 0);
        const myIdx = rows.findIndex((r) => toNum(r.id, 0) === myId);
        const list = rows.slice(0, RANK_LIMIT).map((r, i) => ({
          id: r.id,
          name: r.name,
          server_id: r.server_id || 1,
          level: r.level || 1,
          show: Array.isArray(r.show) ? r.show : [],
          officer: toNum(r.officer, 0),
          fc: toNum(r.fc, 1000),
          rank: i + 1,
          val: toNum(r.val, 0),
        }));
        return fillReply(protocol, 23510, {
          activity_id: activityId,
          list,
          self_rank: myIdx >= 0 ? myIdx + 1 : 0,
          self_val: myIdx >= 0 ? toNum(rows[myIdx].val, 0) : 0,
        });
      },
    },
    {
      id: 23511,
      status: "partial",
      path: PATH,
      note: "活动奖池面板查询（当前客户端包无 bc1ToSer 调用；奖池/任务采用默认模板，消耗优先匹配转盘配置）",
      fn: (ctx) => {
        const activityId = toNum(ctx.data?.activity_id, 0);
        if (activityId <= 0) {
          return fillReply(protocol, 23511, {
            activity_id: 0,
            one_loss: [],
            ten_loss: [],
            times: 0,
            pool: [],
            task_list: [],
          });
        }
        const { oneLoss, tenLoss } = resolvePoolCosts(ctx.config, activityId);
        const { st, dirty } = getPoolActState(ctx.player, activityId);
        if (dirty) savePlayer(ctx);
        return fillReply(protocol, 23511, {
          activity_id: activityId,
          one_loss: oneLoss.map((c) => ({ base_id: c.id, num: c.num })),
          ten_loss: tenLoss.map((c) => ({ base_id: c.id, num: c.num })),
          times: clampInt(st.times, 0, 127),
          pool: st.pool,
          task_list: buildTaskList(st),
        });
      },
    },
    {
      id: 23512,
      status: "partial",
      path: PATH,
      note: "活动奖池抽奖（当前客户端包无 bc1ToSer 调用；真实扣费发奖并同步排行，奖池内容为默认模板）",
      fn: (ctx) => {
        const activityId = toNum(ctx.data?.activity_id, 0);
        const drawType = toNum(ctx.data?.type, 0);
        if (activityId <= 0 || (drawType !== 1 && drawType !== 2)) {
          return fillReply(protocol, 23512, {
            code: 0,
            msg: "参数错误",
            activity_id: activityId,
            times: 0,
            pool: [],
            last_pos: 0,
            reward: [],
          });
        }
        const count = drawType === 2 ? 10 : 1;
        const { oneLoss, tenLoss } = resolvePoolCosts(ctx.config, activityId);
        const cost = drawType === 2 ? tenLoss : oneLoss;
        const { st } = getPoolActState(ctx.player, activityId);
        if (!spendItems(ctx, cost)) {
          return fillReply(protocol, 23512, {
            code: 0,
            msg: "道具或货币不足",
            activity_id: activityId,
            times: clampInt(st.times, 0, 127),
            pool: st.pool,
            last_pos: st.last_pos,
            reward: [],
          });
        }

        const rewardAgg = new Map();
        const grantList = [];
        for (let i = 0; i < count; i++) {
          let avail = st.pool.filter((s) => toNum(s.number, 0) > 0);
          if (avail.length === 0) {
            st.pool = cloneDefaultPool();
            avail = st.pool;
          }
          const idx = Math.abs(toNum(st.cursor, 0)) % avail.length;
          const slot = avail[idx];
          st.cursor = toNum(st.cursor, 0) + 1;
          slot.number = Math.max(0, toNum(slot.number, 0) - 1);
          st.last_pos = slot.pos;
          for (const g of slot.show_gain) {
            const bid = toNum(g.base_id, 0);
            const num = toNum(g.num, 0);
            if (bid <= 0 || num <= 0) continue;
            rewardAgg.set(bid, (rewardAgg.get(bid) || 0) + num);
            grantList.push({ id: bid, num });
          }
        }
        grantItems(ctx, grantList);
        st.times = toNum(st.times, 0) + count;
        upsertActRankScore(ctx.store, ctx.player, activityId, st.times, nowMs(ctx));
        savePlayer(ctx);

        const reward = [...rewardAgg.entries()].map(([base_id, num]) => ({ base_id, num }));
        return fillReply(protocol, 23512, {
          code: 1,
          msg: "ok",
          activity_id: activityId,
          times: clampInt(st.times, 0, 127),
          pool: st.pool,
          last_pos: st.last_pos,
          reward,
        });
      },
    },
    {
      id: 23513,
      status: "partial",
      path: PATH,
      note: "领取活动奖池任务奖励（当前客户端包无 bc1ToSer 调用；任务为默认模板，支持幂等领奖）",
      fn: (ctx) => {
        const activityId = toNum(ctx.data?.activity_id, 0);
        const taskId = toNum(ctx.data?.task_id, 0);
        if (activityId <= 0 || taskId <= 0) {
          return fillReply(protocol, 23513, { code: 0, msg: "参数错误", activity_id: activityId, task_id: taskId });
        }
        const task = DEFAULT_TASKS.find((t) => t.task_id === taskId);
        if (!task) {
          return fillReply(protocol, 23513, { code: 0, msg: "任务不存在", activity_id: activityId, task_id: taskId });
        }
        const { st } = getPoolActState(ctx.player, activityId);
        if (st.claimed_tasks.includes(taskId)) {
          return fillReply(protocol, 23513, { code: 0, msg: "奖励已领取", activity_id: activityId, task_id: taskId });
        }
        if (toNum(st.times, 0) < task.limit) {
          return fillReply(protocol, 23513, { code: 0, msg: "任务未完成", activity_id: activityId, task_id: taskId });
        }
        grantItems(ctx, task.task_gain.map((g) => ({ id: g.base_id, num: g.num })));
        st.claimed_tasks.push(taskId);
        st.claimed_tasks.sort((a, b) => a - b);
        savePlayer(ctx);
        return fillReply(protocol, 23513, { code: 1, msg: "ok", activity_id: activityId, task_id: taskId });
      },
    },
    {
      id: 23520,
      status: "implemented",
      path: PATH,
      note: "限时连充礼包列表查询（xkclmtczctrl.ts + yy_acc_gift_cfg + 只读桥接 economy.recharge.purchased）",
      fn: (ctx) => {
        const activityId = toNum(ctx.data?.activity_id, 0);
        const { list, dirty } = syncLmtCzList(ctx, activityId);
        if (dirty) savePlayer(ctx);
        return fillReply(protocol, 23520, { activity_id: activityId, list });
      },
    },
    {
      id: 23521,
      status: "implemented",
      path: PATH,
      note: "领取限时连充礼包档位奖励（xkclmtczctrl.ts，顺序解锁与幂等防重）",
      fn: (ctx) => {
        const activityId = toNum(ctx.data?.activity_id, 0);
        const giftId = toNum(ctx.data?.id, 0);
        const { rows, list, st, dirty } = syncLmtCzList(ctx, activityId);
        if (!st || rows.length === 0) {
          return fillReply(protocol, 23521, { code: 0, msg: "活动不存在", activity_id: activityId, id: giftId });
        }
        const row = rows.find((r) => r.gift_id === giftId);
        const item = list.find((it) => it.gift_id === giftId);
        if (!row || !item) {
          if (dirty) savePlayer(ctx);
          return fillReply(protocol, 23521, { code: 0, msg: "档位不存在", activity_id: activityId, id: giftId });
        }
        if (item.status === 2) {
          if (dirty) savePlayer(ctx);
          return fillReply(protocol, 23521, { code: 0, msg: "奖励已领取", activity_id: activityId, id: giftId });
        }
        if (item.type === 1) {
          if (dirty) savePlayer(ctx);
          return fillReply(protocol, 23521, { code: 0, msg: "请先完成充值购买", activity_id: activityId, id: giftId });
        }
        if (item.status === 0) {
          if (dirty) savePlayer(ctx);
          return fillReply(protocol, 23521, { code: 0, msg: "前置档位未完成", activity_id: activityId, id: giftId });
        }
        grantItems(ctx, row.gain);
        st.granted.push(giftId);
        st.claimed.push(giftId);
        st.claimed.sort((a, b) => a - b);
        savePlayer(ctx);
        return fillReply(protocol, 23521, { code: 1, msg: "ok", activity_id: activityId, id: giftId });
      },
    },
    {
      id: 23550,
      status: "implemented",
      path: PATH,
      note: "活动确认/回执（当前客户端包无 bc1ToSer 调用，持久化确认时间并回显 activity_id）",
      fn: (ctx) => {
        const activityId = toNum(ctx.data?.activity_id, 0);
        if (activityId > 0) {
          const extraB = getBucket(ctx.player, "activities", "extraB", () => ({}));
          if (!extraB.actAck || typeof extraB.actAck !== "object") extraB.actAck = {};
          extraB.actAck[String(activityId)] = nowSec(ctx);
          savePlayer(ctx);
        }
        return fillReply(protocol, 23550, { activity_id: activityId });
      },
    },
  ];
}
