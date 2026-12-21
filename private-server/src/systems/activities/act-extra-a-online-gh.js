// Activities Extra A: onlineawardctrl.ts (22200-22201) + ghctrl.ts (22250-22256, 32316-32319)
import {
  asInt,
  dayNumber,
  fillReply,
  getBucket,
  grantItems,
  nowMs,
  nowSec,
  parseGoodsStr,
  readConfig,
  savePlayer,
  todayKey,
} from "../ext-helpers.js";

const DAY_SEC = 86400;
const TZ_OFFSET_SEC = 8 * 3600;
const GH_COUPON_ITEM_ID = 9999996;
const DEFAULT_GH_COUPON_NUM = 100;
const DEFAULT_OPEN_STATUS = 1;

function hasOwn(obj, key) {
  return Boolean(obj && typeof obj === "object" && Object.prototype.hasOwnProperty.call(obj, key));
}

function getExtraA(player) {
  return getBucket(player, "activities", "extraA", () => ({}));
}

function getPlayerOpenDay(player, ms) {
  if (typeof player?.openTime === "number" && player.openTime > 0) {
    const startSec = player.openTime > 1e12 ? Math.floor(player.openTime / 1000) : Math.floor(player.openTime);
    return Math.max(1, Math.floor((ms / 1000 - startSec) / DAY_SEC) + 1);
  }
  const createdRaw = player?.createTime ?? player?.createdAt ?? player?.state?.core?.createTime;
  const createdMs = typeof createdRaw === "number" && createdRaw > 0
    ? (createdRaw < 1e12 ? createdRaw * 1000 : createdRaw)
    : ms;
  return Math.max(1, dayNumber(ms) - dayNumber(createdMs) + 1);
}

function startOfDayUtc8Sec(sec) {
  const shifted = sec + TZ_OFFSET_SEC;
  const mod = ((shifted % DAY_SEC) + DAY_SEC) % DAY_SEC;
  return shifted - mod - TZ_OFFSET_SEC;
}

// ---------- onlineawardctrl.ts (22200, 22201) ----------

function ensureOnlineState(player, ms) {
  const extra = getExtraA(player);
  if (!extra.online || typeof extra.online !== "object") {
    extra.online = {
      dayKey: todayKey(ms),
      loginDays: 1,
      onlineSec: 0,
      lastTickMs: ms,
      claimed: {},
    };
    return { st: extra.online, dirty: true };
  }
  const st = extra.online;
  let dirty = false;
  if (!st.claimed || typeof st.claimed !== "object") {
    st.claimed = {};
    dirty = true;
  }
  const tk = todayKey(ms);
  if (st.dayKey !== tk) {
    st.dayKey = tk;
    st.loginDays = Math.max(1, asInt(st.loginDays, 1) + 1);
    st.onlineSec = 0;
    st.lastTickMs = ms;
    dirty = true;
  } else {
    const last = asInt(st.lastTickMs, ms);
    const delta = Math.min(120, Math.max(0, Math.floor((ms - last) / 1000)));
    if (delta > 0) {
      st.onlineSec = Math.min(DAY_SEC, asInt(st.onlineSec, 0) + delta);
      st.lastTickMs = ms;
      dirty = true;
    } else if (ms - last > 120000 || ms < last) {
      st.lastTickMs = ms;
      dirty = true;
    }
  }
  return { st, dirty };
}

function getOnlineClaimedIds(st) {
  return Object.keys(st.claimed)
    .filter((k) => st.claimed[k])
    .map((k) => asInt(k, 0))
    .filter((id) => id > 0)
    .sort((a, b) => a - b);
}

function buildOnlineReply(protocol, st) {
  return fillReply(protocol, 22200, {
    d2a3y: asInt(st.loginDays, 1),
    s2e3c: asInt(st.onlineSec, 0),
    r2e3ward: getOnlineClaimedIds(st).map((i2d) => ({ i2d })),
  });
}

// ---------- ghctrl.ts (22250-22256, 32316-32319) ----------

function ensureGhState(player, ms) {
  const extra = getExtraA(player);
  let dirty = false;
  if (!extra.gh || typeof extra.gh !== "object") {
    extra.gh = {
      tab1: { dayKey: todayKey(ms), status: 0, claimed: {} },
      tab2: { boughtActs: {} },
      tab3: { sec: 0, claimed: {} },
      tab4: { acts: {} },
      tab5: { status: 0 },
      syncedPurchased: {},
    };
    dirty = true;
  }
  const gh = extra.gh;
  if (!gh.tab1 || typeof gh.tab1 !== "object") { gh.tab1 = { dayKey: todayKey(ms), status: 0, claimed: {} }; dirty = true; }
  if (!gh.tab1.claimed || typeof gh.tab1.claimed !== "object") { gh.tab1.claimed = {}; dirty = true; }
  if (!gh.tab2 || typeof gh.tab2 !== "object") { gh.tab2 = { boughtActs: {} }; dirty = true; }
  if (!gh.tab2.boughtActs || typeof gh.tab2.boughtActs !== "object") { gh.tab2.boughtActs = {}; dirty = true; }
  if (!gh.tab3 || typeof gh.tab3 !== "object") { gh.tab3 = { sec: 0, claimed: {} }; dirty = true; }
  if (!gh.tab3.claimed || typeof gh.tab3.claimed !== "object") { gh.tab3.claimed = {}; dirty = true; }
  if (!gh.tab4 || typeof gh.tab4 !== "object") { gh.tab4 = { acts: {} }; dirty = true; }
  if (!gh.tab4.acts || typeof gh.tab4.acts !== "object") { gh.tab4.acts = {}; dirty = true; }
  if (!gh.tab5 || typeof gh.tab5 !== "object") { gh.tab5 = { status: 0 }; dirty = true; }
  if (!gh.syncedPurchased || typeof gh.syncedPurchased !== "object") { gh.syncedPurchased = {}; dirty = true; }

  const tk = todayKey(ms);
  if (gh.tab1.dayKey !== tk) {
    gh.tab1.dayKey = tk;
    gh.tab1.claimed = {};
    gh.tab1.status = 0;
    dirty = true;
  }
  return { gh, dirty };
}

function getPurchasedMap(player) {
  const purchased = player?.state?.economy?.recharge?.purchased;
  return purchased && typeof purchased === "object" && !Array.isArray(purchased) ? purchased : null;
}

function syncGhPurchases(ctx, gh, ms, sec, targetTab4ActId = 0, excludeTab4GiftId = 0) {
  const purchased = getPurchasedMap(ctx.player);
  if (!purchased) return false;
  const synced = gh.syncedPurchased;
  let changed = false;

  const ghCfg = readConfig(ctx.config, "gh_charge_cfg") || {};
  const baseChargeId = asInt(ghCfg?.["1"]?.["2"]?.v2a3lue, 0);
  if (baseChargeId > 0) {
    const k = String(baseChargeId);
    const bought = asInt(purchased[k], 0);
    const done = asInt(synced[k], 0);
    if (bought > done) {
      synced[k] = bought;
      if (asInt(gh.tab3.sec, 0) <= 0) {
        gh.tab3.sec = sec;
      }
      const row = hasOwn(ghCfg?.["2"], k) ? ghCfg["2"][k] : null;
      if (row && !gh.tab3.claimed[k]) {
        grantItems(ctx, parseGoodsStr(row.g2a3in));
        gh.tab3.claimed[k] = 1;
      }
      changed = true;
    }
  }

  const openDay = getPlayerOpenDay(ctx.player, ms);
  const sheet3 = ghCfg?.["3"] || {};
  const activeTab1Rows = Object.entries(sheet3)
    .filter(([, row]) => row && typeof row === "object" && openDay >= asInt(row.m2i3n, 1) && openDay <= asInt(row.m2a3x, 99999));
  for (const [idStr, row] of activeTab1Rows) {
    const cid = asInt(row.c2h3arge_id, 0);
    if (cid <= 0 || asInt(row.t2y3pe, 0) !== 2) continue;
    const ck = String(cid);
    const bought = asInt(purchased[ck], 0);
    const done = asInt(synced[ck], 0);
    if (bought > done) {
      synced[ck] = bought;
      if (!gh.tab1.claimed[idStr]) {
        grantItems(ctx, parseGoodsStr(row.g2a3in));
        gh.tab1.claimed[idStr] = 1;
        gh.tab1.status = 1;
        for (const [subId, subRow] of activeTab1Rows) {
          if (asInt(subRow.t2y3pe, 0) === 1) gh.tab1.claimed[subId] = 1;
        }
      }
      changed = true;
    }
  }
  for (const [idStr, row] of activeTab1Rows) {
    const cid = asInt(row.c2h3arge_id, 0);
    if (cid <= 0 || asInt(row.t2y3pe, 0) !== 1) continue;
    const ck = String(cid);
    const bought = asInt(purchased[ck], 0);
    const done = asInt(synced[ck], 0);
    if (bought > done) {
      synced[ck] = bought;
      if (!gh.tab1.claimed[idStr]) {
        grantItems(ctx, parseGoodsStr(row.g2a3in));
        gh.tab1.claimed[idStr] = 1;
      }
      changed = true;
    }
  }

  const bigCfg = readConfig(ctx.config, "yy_big_direct_cfg")?.["2"] || {};
  for (const [actKey, row] of Object.entries(bigCfg)) {
    const cid = asInt(row?.c2h3arge_id, 0);
    if (cid <= 0) continue;
    const ck = String(cid);
    const bought = asInt(purchased[ck], 0);
    const done = asInt(synced[ck], 0);
    if (bought > done) {
      synced[ck] = bought;
      if (!gh.tab2.boughtActs[actKey]) {
        grantItems(ctx, parseGoodsStr(row.g2a3in));
        gh.tab2.boughtActs[actKey] = 1;
      }
      changed = true;
    }
  }

  if (targetTab4ActId > 0) {
    const dbCfg = readConfig(ctx.config, "yy_gh_direct_buy_cfg") || {};
    const rows = getGhTab4Rows(dbCfg, targetTab4ActId).filter((r) => asInt(r.c2h3arge_id, 0) > 0);
    if (rows.length > 0) {
      const actState = getGhTab4Act(gh, targetTab4ActId, sec);
      for (const row of rows) {
        const giftId = asInt(row.i2d, 0);
        if (excludeTab4GiftId > 0 && giftId === excludeTab4GiftId) continue;
        const cid = asInt(row.c2h3arge_id, 0);
        const ck = String(cid);
        const bought = asInt(purchased[ck], 0);
        const done = asInt(synced[ck], 0);
        if (bought > done && !actState.bought[String(giftId)]) {
          synced[ck] = bought;
          actState.bought[String(giftId)] = 1;
          grantItems(ctx, parseGoodsStr(row.g2a3in));
          changed = true;
        }
      }
    }
  }

  return changed;
}

function getGhTab4Rows(cfg, actId) {
  if (actId <= 0) return [];
  const sheet2 = cfg?.["2"] || {};
  const rows = [];
  for (const row of Object.values(sheet2)) {
    if (!row || typeof row !== "object") continue;
    if (asInt(row.a2c3tivity_id, 0) !== actId) continue;
    rows.push(row);
  }
  rows.sort((a, b) => asInt(a.i2d, 0) - asInt(b.i2d, 0));
  return rows;
}

function getGhTab4Act(gh, actId, sec) {
  const key = String(actId);
  if (!gh.tab4.acts[key] || typeof gh.tab4.acts[key] !== "object") {
    gh.tab4.acts[key] = {
      startSec: sec,
      bought: {},
      progressClaimed: {},
    };
  }
  const act = gh.tab4.acts[key];
  if (!act.bought || typeof act.bought !== "object") act.bought = {};
  if (!act.progressClaimed || typeof act.progressClaimed !== "object") act.progressClaimed = {};
  if (!act.startSec || act.startSec <= 0) act.startSec = sec;
  return act;
}

function buildGhTab4List(rows, actState, sec) {
  const elapsedDays = Math.max(0, Math.floor((sec - asInt(actState.startSec, sec)) / DAY_SEC));
  const list = [];
  let prevDone = true;
  for (const row of rows) {
    const giftId = asInt(row.i2d, 0);
    const chargeId = asInt(row.c2h3arge_id, 0);
    const dayCond = Math.max(1, asInt(row.day_cond, 1));
    const isBought = Boolean(actState.bought[String(giftId)]);
    let status = 0;
    if (isBought) {
      status = 2;
    } else if (prevDone && elapsedDays >= dayCond - 1) {
      status = 1;
    }
    prevDone = isBought;
    const gain = parseGoodsStr(row.g2a3in).map((g) => ({ base_id: g.id, num: g.num }));
    list.push({
      gift_id: giftId,
      type: asInt(row.t2y3pe, 0),
      charge_id: chargeId,
      status,
      gain,
    });
  }
  return list;
}

export function buildOnlineAndGhHandlers(protocol) {
  return [
    // ---------- onlineawardctrl.ts ----------
    {
      id: 22200,
      status: "implemented",
      note: "online award status with daily reset and elapsed seconds tracking",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const { st } = ensureOnlineState(ctx.player, ms);
        savePlayer(ctx);
        ctx.send(22200, buildOnlineReply(protocol, st));
      },
    },
    {
      id: 22201,
      status: "implemented",
      note: "claim all eligible online awards from w4e5lfare_cfg[2]",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const { st } = ensureOnlineState(ctx.player, ms);
        const table = readConfig(ctx.config, "w4e5lfare_cfg")?.["2"] || {};
        const mins = Math.floor(asInt(st.onlineSec, 0) / 60);
        const loginDays = asInt(st.loginDays, 1);
        const newlyClaimed = [];
        const items = [];
        const entries = Object.entries(table).sort(([a], [b]) => asInt(a, 0) - asInt(b, 0));
        for (const [idStr, row] of entries) {
          const id = asInt(idStr, 0);
          if (id <= 0 || st.claimed[idStr] || !row || typeof row !== "object") continue;
          const needDay = Math.max(1, asInt(row.d2a3y, 1));
          const needMin = Math.max(0, asInt(row.m2i3nute, 0));
          if (loginDays < needDay || mins < needMin) continue;
          const parsed = parseGoodsStr(row.g2a3in);
          items.push(...parsed);
          st.claimed[idStr] = 1;
          newlyClaimed.push(id);
        }
        if (newlyClaimed.length === 0) {
          savePlayer(ctx);
          ctx.send(22201, fillReply(protocol, 22201, {
            r2e3s: 0,
            m2s3g: "暂无可领取的在线奖励",
            r2e3ward: getOnlineClaimedIds(st).map((i2d) => ({ i2d })),
          }));
          return;
        }
        grantItems(ctx, items);
        savePlayer(ctx);
        ctx.send(22201, fillReply(protocol, 22201, {
          r2e3s: 1,
          m2s3g: "领取成功",
          r2e3ward: getOnlineClaimedIds(st).map((i2d) => ({ i2d })),
        }));
      },
    },

    // ---------- ghctrl.ts ----------
    {
      id: 22250,
      status: "implemented",
      note: "gh tab3 continuous charge reward state (syncs economy.recharge.purchased)",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const { gh, dirty } = ensureGhState(ctx.player, ms);
        const synced = syncGhPurchases(ctx, gh, ms, sec);
        if (dirty || synced) savePlayer(ctx);
        const reward = Object.keys(gh.tab3.claimed)
          .filter((k) => gh.tab3.claimed[k])
          .map((k) => ({ id: asInt(k, 0) }))
          .filter((r) => r.id > 0)
          .sort((a, b) => a.id - b.id);
        ctx.send(22250, fillReply(protocol, 22250, {
          sec: asInt(gh.tab3.sec, 0),
          reward,
        }));
      },
    },
    {
      id: 22251,
      status: "implemented",
      note: "claim gh tab3 reward by day eligibility from gh_charge_cfg[2]",
      fn: (ctx) => {
        const data = ctx.data || {};
        const id = asInt(data.id, 0);
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const { gh, dirty } = ensureGhState(ctx.player, ms);
        const synced = syncGhPurchases(ctx, gh, ms, sec);
        if (dirty || synced) savePlayer(ctx);
        const cfg = readConfig(ctx.config, "gh_charge_cfg");
        const key = String(id);
        const row = id > 0 && hasOwn(cfg?.["2"], key) ? cfg["2"][key] : null;
        if (!row) {
          ctx.send(22251, fillReply(protocol, 22251, { res: 0, msg: "奖励不存在", id: 0 }));
          return;
        }
        const chargeSec = asInt(gh.tab3.sec, 0);
        if (chargeSec <= 0) {
          ctx.send(22251, fillReply(protocol, 22251, { res: 0, msg: "尚未达成激活条件", id: 0 }));
          return;
        }
        if (gh.tab3.claimed[key]) {
          ctx.send(22251, fillReply(protocol, 22251, { res: 0, msg: "奖励已领取", id: 0 }));
          return;
        }
        const baseChargeId = asInt(cfg?.["1"]?.["2"]?.v2a3lue, 0);
        const reqDay = asInt(row.d2a3y, 1) === baseChargeId ? 1 : Math.max(1, asInt(row.d2a3y, 1));
        const unlockSec = startOfDayUtc8Sec(chargeSec) + (reqDay - 1) * DAY_SEC;
        if (sec < unlockSec) {
          ctx.send(22251, fillReply(protocol, 22251, { res: 0, msg: "未到领取天数", id: 0 }));
          return;
        }
        grantItems(ctx, parseGoodsStr(row.g2a3in));
        gh.tab3.claimed[key] = 1;
        savePlayer(ctx);
        ctx.send(22251, fillReply(protocol, 22251, { res: 1, msg: "领取成功", id }));
      },
    },
    {
      id: 22252,
      status: "implemented",
      note: "gh tab1 daily free/charge gift status (syncs economy.recharge.purchased)",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const { gh, dirty } = ensureGhState(ctx.player, ms);
        const synced = syncGhPurchases(ctx, gh, ms, sec);
        if (dirty || synced) savePlayer(ctx);
        const reward = Object.keys(gh.tab1.claimed)
          .filter((k) => gh.tab1.claimed[k])
          .map((k) => ({ id: asInt(k, 0) }))
          .filter((r) => r.id > 0)
          .sort((a, b) => a.id - b.id);
        ctx.send(22252, fillReply(protocol, 22252, {
          status: asInt(gh.tab1.status, 0),
          reward,
        }));
      },
    },
    {
      id: 22253,
      status: "implemented",
      note: "claim gh tab1 daily free gift from gh_charge_cfg[3]",
      fn: (ctx) => {
        const data = ctx.data || {};
        const id = asInt(data.id, 0);
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const { gh, dirty } = ensureGhState(ctx.player, ms);
        const synced = syncGhPurchases(ctx, gh, ms, sec);
        if (dirty || synced) savePlayer(ctx);
        const sheet3 = readConfig(ctx.config, "gh_charge_cfg")?.["3"];
        const key = String(id);
        const row = id > 0 && hasOwn(sheet3, key) ? sheet3[key] : null;
        if (!row) {
          ctx.send(22253, fillReply(protocol, 22253, { res: 0, msg: "礼包不存在", id }));
          return;
        }
        if (asInt(row.c2h3arge_id, 0) > 0) {
          ctx.send(22253, fillReply(protocol, 22253, { res: 0, msg: "需通过充值购买", id }));
          return;
        }
        const openDay = getPlayerOpenDay(ctx.player, ms);
        const minDay = asInt(row.m2i3n, 1);
        const maxDay = asInt(row.m2a3x, 99999);
        if (openDay < minDay || openDay > maxDay) {
          ctx.send(22253, fillReply(protocol, 22253, { res: 0, msg: "不在可领取天数范围内", id }));
          return;
        }
        if (gh.tab1.claimed[key]) {
          ctx.send(22253, fillReply(protocol, 22253, { res: 0, msg: "今日已领取", id }));
          return;
        }
        grantItems(ctx, parseGoodsStr(row.g2a3in));
        gh.tab1.claimed[key] = 1;
        savePlayer(ctx);
        ctx.send(22253, fillReply(protocol, 22253, { res: 1, msg: "领取成功", id }));
      },
    },
    {
      id: 22254,
      status: "implemented",
      note: "gh tab5 coupon claim status",
      fn: (ctx) => {
        const { gh, dirty } = ensureGhState(ctx.player, nowMs(ctx));
        if (dirty) savePlayer(ctx);
        ctx.send(22254, fillReply(protocol, 22254, { status: asInt(gh.tab5.status, 0) }));
      },
    },
    {
      id: 22255,
      status: "implemented",
      note: "claim one-time gh tab5 coupon reward from gh_charge_cfg[1][3]",
      fn: (ctx) => {
        const { gh, dirty } = ensureGhState(ctx.player, nowMs(ctx));
        if (asInt(gh.tab5.status, 0) === 1) {
          if (dirty) savePlayer(ctx);
          ctx.send(22255, fillReply(protocol, 22255, { res: 0, msg: "已领取过优惠券" }));
          return;
        }
        const couponNum = Math.max(1, asInt(readConfig(ctx.config, "gh_charge_cfg")?.["1"]?.["3"]?.v2a3lue, DEFAULT_GH_COUPON_NUM));
        grantItems(ctx, [{ id: GH_COUPON_ITEM_ID, num: couponNum }]);
        gh.tab5.status = 1;
        savePlayer(ctx);
        ctx.send(22255, fillReply(protocol, 22255, { res: 1, msg: "领取成功" }));
      },
    },
    {
      id: 22256,
      status: "implemented",
      note: "gh activity open status",
      fn: (ctx) => {
        ctx.send(22256, fillReply(protocol, 22256, { status: DEFAULT_OPEN_STATUS }));
      },
    },
    {
      id: 32316,
      status: "implemented",
      note: "gh tab2 big direct buy status (syncs economy.recharge.purchased)",
      fn: (ctx) => {
        const data = ctx.data || {};
        const actId = asInt(data.activity_id, 0);
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const { gh, dirty } = ensureGhState(ctx.player, ms);
        const synced = syncGhPurchases(ctx, gh, ms, sec);
        if (dirty || synced) savePlayer(ctx);
        const status = gh.tab2.boughtActs[String(actId)] ? 1 : 0;
        ctx.send(32316, fillReply(protocol, 32316, { activity_id: actId, status }));
      },
    },
    {
      id: 32317,
      status: "implemented",
      note: "gh tab4 direct buy gift list and progress from yy_gh_direct_buy_cfg",
      fn: (ctx) => {
        const data = ctx.data || {};
        const actId = asInt(data.activity_id, 0);
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const { gh, dirty } = ensureGhState(ctx.player, ms);
        const cfg = readConfig(ctx.config, "yy_gh_direct_buy_cfg") || {};
        const rows = getGhTab4Rows(cfg, actId);
        if (rows.length === 0) {
          const synced = syncGhPurchases(ctx, gh, ms, sec);
          if (dirty || synced) savePlayer(ctx);
          ctx.send(32317, fillReply(protocol, 32317, {
            activity_id: actId,
            list: [],
            progress_list: [],
            now_progress: 0,
          }));
          return;
        }
        const synced = syncGhPurchases(ctx, gh, ms, sec, actId);
        const actState = getGhTab4Act(gh, actId, sec);
        const list = buildGhTab4List(rows, actState, sec);
        const progressList = Object.keys(actState.progressClaimed)
          .filter((k) => actState.progressClaimed[k])
          .map((k) => ({ id: asInt(k, 0) }))
          .filter((r) => r.id > 0)
          .sort((a, b) => a.id - b.id);
        const maxProgress = asInt(cfg?.["1"]?.max_progress?.v2a3l, 30);
        const nowProgress = Math.min(maxProgress, Object.keys(actState.bought).filter((k) => actState.bought[k]).length);
        if (dirty || synced || !Object.prototype.hasOwnProperty.call(gh.tab4.acts, String(actId))) {
          savePlayer(ctx);
        }
        ctx.send(32317, fillReply(protocol, 32317, {
          activity_id: actId,
          list,
          progress_list: progressList,
          now_progress: nowProgress,
        }));
      },
    },
    {
      id: 32318,
      status: "partial",
      note: "claim gh tab4 free gifts or paid tiers backed by economy.recharge.purchased; no direct charge.js push hook",
      fn: (ctx) => {
        const data = ctx.data || {};
        const actId = asInt(data.activity_id, 0);
        const giftId = asInt(data.gift_id, 0);
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const { gh, dirty } = ensureGhState(ctx.player, ms);
        const cfg = readConfig(ctx.config, "yy_gh_direct_buy_cfg") || {};
        const rows = getGhTab4Rows(cfg, actId);
        const synced = syncGhPurchases(ctx, gh, ms, sec, rows.length > 0 ? actId : 0, giftId);
        if (rows.length === 0) {
          if (dirty || synced) savePlayer(ctx);
          ctx.send(32318, fillReply(protocol, 32318, {
            code: 0,
            msg: "礼包不存在",
            activity_id: actId,
            gift_id: giftId,
          }));
          return;
        }
        const actState = getGhTab4Act(gh, actId, sec);
        const list = buildGhTab4List(rows, actState, sec);
        const entry = list.find((g) => g.gift_id === giftId);
        if (!entry) {
          if (dirty || synced) savePlayer(ctx);
          ctx.send(32318, fillReply(protocol, 32318, {
            code: 0,
            msg: "礼包不存在",
            activity_id: actId,
            gift_id: giftId,
          }));
          return;
        }
        if (entry.status === 2) {
          if (dirty || synced) savePlayer(ctx);
          ctx.send(32318, fillReply(protocol, 32318, {
            code: 0,
            msg: "礼包已领取",
            activity_id: actId,
            gift_id: giftId,
          }));
          return;
        }
        if (entry.charge_id > 0) {
          const purchased = getPurchasedMap(ctx.player);
          const ck = String(entry.charge_id);
          const bought = purchased ? asInt(purchased[ck], 0) : 0;
          const done = asInt(gh.syncedPurchased[ck], 0);
          if (bought > done) {
            gh.syncedPurchased[ck] = bought;
            grantItems(ctx, entry.gain.map((g) => ({ id: g.base_id, num: g.num })));
            actState.bought[String(giftId)] = 1;
            savePlayer(ctx);
            ctx.send(32318, fillReply(protocol, 32318, {
              code: 1,
              msg: "领取成功",
              activity_id: actId,
              gift_id: giftId,
            }));
            return;
          }
          if (dirty || synced) savePlayer(ctx);
          ctx.send(32318, fillReply(protocol, 32318, {
            code: 0,
            msg: "需通过充值购买",
            activity_id: actId,
            gift_id: giftId,
          }));
          return;
        }
        if (entry.status !== 1) {
          if (dirty || synced) savePlayer(ctx);
          ctx.send(32318, fillReply(protocol, 32318, {
            code: 0,
            msg: "未满足解锁条件",
            activity_id: actId,
            gift_id: giftId,
          }));
          return;
        }
        grantItems(ctx, entry.gain.map((g) => ({ id: g.base_id, num: g.num })));
        actState.bought[String(giftId)] = 1;
        savePlayer(ctx);
        ctx.send(32318, fillReply(protocol, 32318, {
          code: 1,
          msg: "领取成功",
          activity_id: actId,
          gift_id: giftId,
        }));
      },
    },
    {
      id: 32319,
      status: "implemented",
      note: "claim gh tab4 progress milestone reward from yy_gh_direct_buy_cfg[3]",
      fn: (ctx) => {
        const data = ctx.data || {};
        const actId = asInt(data.activity_id, 0);
        const id = asInt(data.id, 0);
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const { gh, dirty } = ensureGhState(ctx.player, ms);
        const cfg = readConfig(ctx.config, "yy_gh_direct_buy_cfg") || {};
        const key = String(id);
        const row = id > 0 && hasOwn(cfg?.["3"], key) ? cfg["3"][key] : null;
        if (!row || asInt(row.a2c3t_id, 0) !== actId) {
          if (dirty) savePlayer(ctx);
          ctx.send(32319, fillReply(protocol, 32319, {
            code: 0,
            msg: "进度奖励不存在",
            activity_id: actId,
            id,
          }));
          return;
        }
        const synced = syncGhPurchases(ctx, gh, ms, sec, actId);
        const actState = getGhTab4Act(gh, actId, sec);
        if (actState.progressClaimed[key]) {
          if (dirty || synced) savePlayer(ctx);
          ctx.send(32319, fillReply(protocol, 32319, {
            code: 0,
            msg: "奖励已领取",
            activity_id: actId,
            id,
          }));
          return;
        }
        const nowProgress = Object.keys(actState.bought).filter((k) => actState.bought[k]).length;
        const need = Math.max(0, asInt(row.progress, 0));
        if (nowProgress < need) {
          if (dirty || synced) savePlayer(ctx);
          ctx.send(32319, fillReply(protocol, 32319, {
            code: 0,
            msg: "进度不足",
            activity_id: actId,
            id,
          }));
          return;
        }
        grantItems(ctx, parseGoodsStr(row.g2a3in));
        actState.progressClaimed[key] = 1;
        savePlayer(ctx);
        ctx.send(32319, fillReply(protocol, 32319, {
          code: 1,
          msg: "领取成功",
          activity_id: actId,
          id,
        }));
      },
    },
  ];
}
