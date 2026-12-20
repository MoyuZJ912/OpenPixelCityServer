// Activities Extra A: pmactctrl.ts (23807, 23808, 23811, 23812, 23815-23817, 23820-23822)
// Platform mini-game tasks backed by s4h5are_cfg (sheets 7, 9, 12, 14).
import {
  asInt,
  fillReply,
  getBucket,
  grantItems,
  nowMs,
  parseGoodsStr,
  readConfig,
  savePlayer,
  todayKey,
} from "../ext-helpers.js";

function hasOwn(obj, key) {
  return Boolean(obj && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key));
}

function ensurePmactState(player, cfg, ms) {
  const extra = getBucket(player, "activities", "extraA", () => ({}));
  let dirty = false;
  if (!extra.pmact || typeof extra.pmact !== "object") {
    extra.pmact = {
      dayKey: todayKey(ms),
      tasks: {},
      douyinFirst: 0,
      douyinFirst1: 0,
      alipay: {},
      ksGame: {},
      wxTasks: {},
    };
    dirty = true;
  }
  const st = extra.pmact;
  if (!st.tasks || typeof st.tasks !== "object") { st.tasks = {}; dirty = true; }
  if (!st.alipay || typeof st.alipay !== "object") { st.alipay = {}; dirty = true; }
  if (!st.ksGame || typeof st.ksGame !== "object") { st.ksGame = {}; dirty = true; }
  if (!st.wxTasks || typeof st.wxTasks !== "object") { st.wxTasks = {}; dirty = true; }

  const tk = todayKey(ms);
  if (st.dayKey !== tk) {
    st.dayKey = tk;
    const sheet9 = cfg?.["9"] || {};
    for (const [idStr, row] of Object.entries(sheet9)) {
      if (asInt(row?.r2e3set, 0) === 1) st.alipay[idStr] = 0;
    }
    for (const key of Object.keys(st.ksGame)) {
      st.ksGame[key] = { count: 0, state: 0 };
    }
    dirty = true;
  }
  return { st, dirty };
}

function buildWxTaskList(cfg, st) {
  const sheet14 = cfg?.["14"] || {};
  return Object.entries(sheet14)
    .map(([idStr, row]) => {
      const id = asInt(idStr, 0);
      const target = Math.max(1, asInt(row?.l2i3mit, 1));
      const cur = st.wxTasks[idStr] || { value: 0, status: 0 };
      return {
        id,
        value: asInt(cur.value, 0),
        target_value: target,
        status: asInt(cur.status, 0),
      };
    })
    .sort((a, b) => a.id - b.id);
}

export function buildPmactHandlers(protocol) {
  return [
    {
      id: 23807,
      status: "implemented",
      note: "platform activity task states from s4h5are_cfg[7]",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "s4h5are_cfg") || {};
        const { st, dirty } = ensurePmactState(ctx.player, cfg, nowMs(ctx));
        if (dirty) savePlayer(ctx);
        const sheet7 = cfg["7"] || {};
        const list = Object.keys(sheet7)
          .map((idStr) => ({
            id: asInt(idStr, 0),
            status: asInt(st.tasks[idStr], 0),
          }))
          .sort((a, b) => a.id - b.id);
        ctx.send(23807, fillReply(protocol, 23807, {
          list,
          douyin_first: asInt(st.douyinFirst, 0),
          douyin_first_1: asInt(st.douyinFirst1, 0),
        }));
      },
    },
    {
      id: 23808,
      status: "implemented",
      note: "complete (op=1) or claim (op=2) platform activity task",
      fn: (ctx) => {
        const data = ctx.data || {};
        const id = asInt(data.id, 0);
        const op = asInt(data.op, 0);
        const cfg = readConfig(ctx.config, "s4h5are_cfg") || {};
        const key = String(id);
        const row = id > 0 && hasOwn(cfg["7"], key) ? cfg["7"][key] : null;
        if (!row) {
          ctx.send(23808, fillReply(protocol, 23808, { res: 0, msg: "任务不存在", id, op }));
          return;
        }
        const { st, dirty } = ensurePmactState(ctx.player, cfg, nowMs(ctx));
        const cur = asInt(st.tasks[key], 0);
        if (op === 1) {
          if (cur === 2) {
            if (dirty) savePlayer(ctx);
            ctx.send(23808, fillReply(protocol, 23808, { res: 0, msg: "奖励已领取", id, op }));
            return;
          }
          if (cur === 0) {
            st.tasks[key] = 1;
            savePlayer(ctx);
          } else if (dirty) {
            savePlayer(ctx);
          }
          ctx.send(23808, fillReply(protocol, 23808, { res: 1, msg: "ok", id, op }));
          return;
        }
        if (op === 2) {
          if (cur === 2) {
            if (dirty) savePlayer(ctx);
            ctx.send(23808, fillReply(protocol, 23808, { res: 0, msg: "奖励已领取", id, op }));
            return;
          }
          if (cur === 0) {
            if (dirty) savePlayer(ctx);
            ctx.send(23808, fillReply(protocol, 23808, { res: 0, msg: "尚未完成任务", id, op }));
            return;
          }
          grantItems(ctx, parseGoodsStr(row.r2e3ward));
          st.tasks[key] = 2;
          savePlayer(ctx);
          ctx.send(23808, fillReply(protocol, 23808, { res: 1, msg: "领取成功", id, op }));
          return;
        }
        if (dirty) savePlayer(ctx);
        ctx.send(23808, fillReply(protocol, 23808, { res: 0, msg: "无效操作", id, op }));
      },
    },
    {
      id: 23811,
      status: "implemented",
      note: "alipay revisit task list from s4h5are_cfg[9]",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "s4h5are_cfg") || {};
        const { st, dirty } = ensurePmactState(ctx.player, cfg, nowMs(ctx));
        if (dirty) savePlayer(ctx);
        const list = Object.keys(cfg?.["9"] || {})
          .map((idStr) => ({
            id: asInt(idStr, 0),
            state: asInt(st.alipay[idStr], 0),
          }))
          .sort((a, b) => a.id - b.id);
        ctx.send(23811, fillReply(protocol, 23811, { list }));
      },
    },
    {
      id: 23812,
      status: "implemented",
      note: "alipay revisit task mark (do=1) or claim (do=2)",
      fn: (ctx) => {
        const data = ctx.data || {};
        const id = asInt(data.id, 0);
        const doOp = asInt(data.do, 0);
        const cfg = readConfig(ctx.config, "s4h5are_cfg") || {};
        const key = String(id);
        const row = id > 0 && hasOwn(cfg["9"], key) ? cfg["9"][key] : null;
        if (!row) {
          ctx.send(23812, fillReply(protocol, 23812, { res: 0, msg: "任务不存在", id, do: doOp }));
          return;
        }
        const { st, dirty } = ensurePmactState(ctx.player, cfg, nowMs(ctx));
        const cur = asInt(st.alipay[key], 0);
        if (doOp === 1) {
          if (cur === 2) {
            if (dirty) savePlayer(ctx);
            ctx.send(23812, fillReply(protocol, 23812, { res: 0, msg: "奖励已领取", id, do: doOp }));
            return;
          }
          const fid = asInt(row.fid, 0);
          if (fid > 0 && asInt(st.alipay[String(fid)], 0) < 1) {
            if (dirty) savePlayer(ctx);
            ctx.send(23812, fillReply(protocol, 23812, { res: 0, msg: "前置任务未完成", id, do: doOp }));
            return;
          }
          if (cur === 0) {
            st.alipay[key] = 1;
            savePlayer(ctx);
          } else if (dirty) {
            savePlayer(ctx);
          }
          ctx.send(23812, fillReply(protocol, 23812, { res: 1, msg: "ok", id, do: doOp }));
          return;
        }
        if (doOp === 2) {
          if (cur === 2) {
            if (dirty) savePlayer(ctx);
            ctx.send(23812, fillReply(protocol, 23812, { res: 0, msg: "奖励已领取", id, do: doOp }));
            return;
          }
          if (cur === 0) {
            if (dirty) savePlayer(ctx);
            ctx.send(23812, fillReply(protocol, 23812, { res: 0, msg: "尚未完成任务", id, do: doOp }));
            return;
          }
          grantItems(ctx, parseGoodsStr(row.r2e3ward));
          st.alipay[key] = 2;
          savePlayer(ctx);
          ctx.send(23812, fillReply(protocol, 23812, { res: 1, msg: "领取成功", id, do: doOp }));
          return;
        }
        if (dirty) savePlayer(ctx);
        ctx.send(23812, fillReply(protocol, 23812, { res: 0, msg: "无效操作", id, do: doOp }));
      },
    },
    {
      id: 23815,
      status: "partial",
      note: "kuaishou android subsidy query returns no-subsidy JSON (external SDK unavailable)",
      fn: (ctx) => {
        ctx.send(23815, fillReply(protocol, 23815, {
          code: 1,
          msg: "ok",
          data: JSON.stringify({ hasSubsidy: false, subsidyLevels: {} }),
        }));
      },
    },
    {
      id: 23816,
      status: "partial",
      note: "kuaishou game circle task list from s4h5are_cfg[12] (no external SDK check)",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "s4h5are_cfg") || {};
        const { st, dirty } = ensurePmactState(ctx.player, cfg, nowMs(ctx));
        if (dirty) savePlayer(ctx);
        const list = Object.keys(cfg?.["12"] || {})
          .map((tStr) => {
            const cur = st.ksGame[tStr] || { count: 0, state: 0 };
            return {
              type: asInt(tStr, 0),
              count: asInt(cur.count, 0),
              state: asInt(cur.state, 0),
            };
          })
          .sort((a, b) => a.type - b.type);
        ctx.send(23816, fillReply(protocol, 23816, { code: 1, msg: "ok", list }));
      },
    },
    {
      id: 23817,
      status: "partial",
      note: "kuaishou game circle reward claim with idempotency (external completion unverified)",
      fn: (ctx) => {
        const data = ctx.data || {};
        const type = asInt(data.type, 0);
        const cfg = readConfig(ctx.config, "s4h5are_cfg") || {};
        const key = String(type);
        const row = type > 0 && hasOwn(cfg["12"], key) ? cfg["12"][key] : null;
        if (!row) {
          ctx.send(23817, fillReply(protocol, 23817, { code: 0, msg: "任务不存在", type }));
          return;
        }
        const { st, dirty } = ensurePmactState(ctx.player, cfg, nowMs(ctx));
        const cur = st.ksGame[key] || { count: 0, state: 0 };
        if (asInt(cur.state, 0) === 2) {
          if (dirty) savePlayer(ctx);
          ctx.send(23817, fillReply(protocol, 23817, { code: 0, msg: "今日已领取", type }));
          return;
        }
        grantItems(ctx, parseGoodsStr(row.r2e3ward));
        st.ksGame[key] = { count: Math.max(asInt(cur.count, 0), asInt(row.l2i3mit, 1)), state: 2 };
        savePlayer(ctx);
        ctx.send(23817, fillReply(protocol, 23817, { code: 1, msg: "领取成功", type }));
      },
    },
    {
      id: 23820,
      status: "implemented",
      note: "wechat game circle task list from s4h5are_cfg[14]",
      fn: (ctx) => {
        const cfg = readConfig(ctx.config, "s4h5are_cfg") || {};
        const { st, dirty } = ensurePmactState(ctx.player, cfg, nowMs(ctx));
        if (dirty) savePlayer(ctx);
        ctx.send(23820, fillReply(protocol, 23820, { task_list: buildWxTaskList(cfg, st) }));
      },
    },
    {
      id: 23821,
      status: "implemented",
      note: "claim completed wechat game circle task reward",
      fn: (ctx) => {
        const data = ctx.data || {};
        const id = asInt(data.id, 0);
        const cfg = readConfig(ctx.config, "s4h5are_cfg") || {};
        const key = String(id);
        const row = id > 0 && hasOwn(cfg["14"], key) ? cfg["14"][key] : null;
        if (!row) {
          ctx.send(23821, fillReply(protocol, 23821, { code: 0, msg: "任务不存在", id }));
          return;
        }
        const { st, dirty } = ensurePmactState(ctx.player, cfg, nowMs(ctx));
        const cur = st.wxTasks[key] || { value: 0, status: 0 };
        if (asInt(cur.status, 0) === 2) {
          if (dirty) savePlayer(ctx);
          ctx.send(23821, fillReply(protocol, 23821, { code: 0, msg: "奖励已领取", id }));
          return;
        }
        if (asInt(cur.status, 0) !== 1) {
          if (dirty) savePlayer(ctx);
          ctx.send(23821, fillReply(protocol, 23821, { code: 0, msg: "尚未达成任务条件", id }));
          return;
        }
        grantItems(ctx, parseGoodsStr(row.r2e3ward));
        cur.status = 2;
        st.wxTasks[key] = cur;
        savePlayer(ctx);
        ctx.send(23821, fillReply(protocol, 23821, { code: 1, msg: "领取成功", id }));
      },
    },
    {
      id: 23822,
      status: "implemented",
      note: "report wechat game circle task progress",
      fn: (ctx) => {
        const data = ctx.data || {};
        const cfg = readConfig(ctx.config, "s4h5are_cfg") || {};
        const { st, dirty } = ensurePmactState(ctx.player, cfg, nowMs(ctx));
        const incoming = Array.isArray(data.task_list) ? data.task_list : [];
        let changed = dirty;
        for (const entry of incoming) {
          const id = asInt(entry?.id, 0);
          const reported = Math.max(0, asInt(entry?.value, 0));
          const key = String(id);
          const row = id > 0 && hasOwn(cfg["14"], key) ? cfg["14"][key] : null;
          if (!row) continue;
          const target = Math.max(1, asInt(row.l2i3mit, 1));
          const cur = st.wxTasks[key] || { value: 0, status: 0 };
          if (asInt(cur.status, 0) === 2) continue;
          const nextVal = Math.min(target, Math.max(asInt(cur.value, 0), reported));
          const nextStatus = nextVal >= target ? 1 : 0;
          if (nextVal !== asInt(cur.value, 0) || nextStatus !== asInt(cur.status, 0)) {
            st.wxTasks[key] = { value: nextVal, status: nextStatus };
            changed = true;
          }
        }
        if (changed) savePlayer(ctx);
        ctx.send(23822, fillReply(protocol, 23822, { code: 1, msg: "ok" }));
      },
    },
  ];
}
