// 粮仓 / 运镖系统（granaryctrl.ts — 10 条协议：31900–31906, 31908–31910）
// 配置表：t4r5ansport_goods_cfg（1=常量, 2=刷新购买消耗, 3=安全度倍率, 4=马车品质, 5=扰乱/襄助奖励, 6=运镖奖励）
// 成功码约定（由 granaryctrl.ts 验证）：c2o3de = 1 成功，0 失败。
// 状态枚举（Bc1eyszt）：0=未运送, 1=运送中, 2=可领奖, 3=已领奖。
import {
  toNum,
  clampInt,
  toInt64Str,
  nowSec,
  fillReply,
  savePlayer,
  saveGlobalDb,
  readConfig,
  spendItems,
  grantItems,
  safePlayerBrief,
} from "../ext-helpers.js";
import {
  SERVER_ID,
  NPC_PROFILES,
  loadLandDb,
  allocLogId,
  getLandState,
  dayKeyOf,
  parseRange,
  parseItems,
  buildShowStr,
  readOpenDay,
} from "./land-common.js";

const MAX_LOGS = 30;
const SECURITY_STEP = 10;
// 与客户端 chatconst.ts Bc1nCt.bc1echl 保持一致
const VALID_HELP_CHANNELS = new Set([
  1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 13, 14, 15, 16,
  25, 27, 28, 29, 30, 31, 32, 33, 34,
]);

function getInteractDailyLimit(config) {
  return Math.max(1, toNum(getTransportConst(config, "l2i3mit_time", 5), 5));
}

function getTransportCfg(config) {
  return readConfig(config, "t4r5ansport_goods_cfg") || {};
}

function getTransportConst(config, key, fallback) {
  const row = getTransportCfg(config)?.["1"]?.[key];
  if (row && row.v2a3lue !== undefined) return row.v2a3lue;
  return fallback;
}

function getRefreshBuyCost(config, buyNum) {
  const tbl = getTransportCfg(config)?.["2"] || {};
  for (const row of Object.values(tbl)) {
    const [min, max] = parseRange(row.t2i3mes, 1, 1);
    if (buyNum >= min && buyNum <= max) return parseItems(row.c2o3st);
  }
  return [{ id: 1, num: 30 }];
}

function getSecurityPct(config, security) {
  const tbl = getTransportCfg(config)?.["3"] || {};
  for (const row of Object.values(tbl)) {
    const [min, max] = parseRange(row.r2a3dius, 0, 100);
    if (security >= min && security <= max) return toNum(row.a2w3ard, 100);
  }
  return security >= 98 ? 100 : security >= 71 ? 80 : 50;
}

function getInteractReward(config, type) {
  const row = getTransportCfg(config)?.["5"]?.[String(type)];
  if (row?.a2w3ard) return parseItems(row.a2w3ard);
  return type === 1
    ? [{ id: 1, num: 30 }, { id: 20130100, num: 1 }]
    : [{ id: 1, num: 30 }, { id: 7, num: 50 }];
}

function getHorseReward(config, horse, openDay) {
  const tbl = getTransportCfg(config)?.["6"] || {};
  for (const row of Object.values(tbl)) {
    if (toNum(row.c2o3lor_id, 0) !== horse) continue;
    const [min, max] = parseRange(row.openday, 1, 99999);
    if (openDay >= min && openDay <= max) return parseItems(row.a2w3ard);
  }
  return parseItems(tbl["101"]?.a2w3ard) || [{ id: 2, num: 100 }];
}

function ensureNpcCarts(db, config) {
  const maxSec = toNum(getTransportConst(config, "m2a3x_security", 100), 100);
  for (let i = 0; i < 4; i++) {
    const npc = NPC_PROFILES[i];
    const key = String(npc.id);
    if (!db.granary.carts[key]) {
      db.granary.carts[key] = {
        id: npc.id,
        name: npc.name,
        serverId: npc.serverId,
        platform: "local",
        zoneId: SERVER_ID,
        sex: npc.sex,
        level: npc.level,
        fc: npc.fc,
        show: [],
        officer: npc.officer,
        state: 1,
        security: Math.max(40, maxSec - i * 10),
        horse: (i % 3) + 1,
        arriveTime: 0,
        coolTime: 0,
        isNpc: true,
        receivedLogs: [],
        updatedAt: 0,
      };
    }
  }
}

function ensureGranaryState(ctx, db) {
  const config = ctx.config;
  const maxSec = toNum(getTransportConst(config, "m2a3x_security", 100), 100);
  const initSec = toNum(getTransportConst(config, "s2e3curity", maxSec), maxSec);
  const defTransport = toNum(getTransportConst(config, "t2r3ansport_times", 3), 3);
  const defRefresh = toNum(getTransportConst(config, "r2e3fresh_times", 3), 3);
  const defInteract = getInteractDailyLimit(config);
  const land = getLandState(ctx.player);
  const day = dayKeyOf(ctx);
  const now = nowSec(ctx);

  if (!land.granary || typeof land.granary !== "object") {
    land.granary = {
      dailyKey: day,
      state: 0,
      security: initSec,
      transportTimes: defTransport,
      refreshTimes: defRefresh,
      buyTimes: 0,
      horse: 1,
      arriveTime: 0,
      disturbTimes: defInteract,
      assistTimes: defInteract,
      coolTime: 0,
      lastHelpTime: 0,
      helpChannel: 0,
      receivedLogs: [],
    };
  }
  const st = land.granary;

  let resetSecurity = false;
  if (st.dailyKey !== day) {
    st.dailyKey = day;
    st.transportTimes = defTransport;
    st.refreshTimes = defRefresh;
    st.buyTimes = 0;
    st.disturbTimes = defInteract;
    st.assistTimes = defInteract;
    st.coolTime = 0;
    st.lastHelpTime = 0;
    if (st.state === 3) {
      st.state = 0;
      st.horse = 1;
      st.security = initSec;
      st.arriveTime = 0;
      resetSecurity = true;
    }
  }

  // 与共享 DB 同步自己马车的最新安全度（可能被其他玩家扰乱/襄助）
  // 注意：跨天重置已领奖马车时不可被前一天共享 DB 的旧安全度覆盖
  const brief = safePlayerBrief(ctx.player);
  const selfKey = String(brief.id);
  const shared = db.granary.carts[selfKey];
  if (shared && !shared.isNpc) {
    if (!resetSecurity) {
      st.security = clampInt(shared.security, 0, maxSec);
    }
    if (Array.isArray(shared.receivedLogs)) {
      st.receivedLogs = shared.receivedLogs.slice(0, MAX_LOGS);
    }
  }

  // 运送时间到达 -> 自动推进到可领奖状态(2)
  if (st.state === 1 && st.arriveTime > 0 && now >= st.arriveTime) {
    st.state = 2;
  }

  ensureNpcCarts(db, config);
  syncSelfCartToDb(ctx, db, st);
  return st;
}

function syncSelfCartToDb(ctx, db, st) {
  const brief = safePlayerBrief(ctx.player);
  if (!brief.id) return;
  const key = String(brief.id);
  const prev = db.granary.carts[key];
  db.granary.carts[key] = {
    id: brief.id,
    name: brief.name,
    serverId: SERVER_ID,
    platform: "local",
    zoneId: SERVER_ID,
    sex: brief.sex,
    level: brief.level,
    fc: brief.fc,
    show: buildShowStr(ctx.player),
    officer: Math.max(1, toNum(ctx.player?.state?.economy?.officer?.level, 1)),
    state: st.state,
    security: st.security,
    horse: st.horse,
    arriveTime: st.arriveTime,
    coolTime: st.coolTime,
    isNpc: false,
    receivedLogs: Array.isArray(prev?.receivedLogs) ? prev.receivedLogs : st.receivedLogs || [],
    updatedAt: nowSec(ctx),
  };
}

function rollNextHorse(curHorse, seed) {
  const r = Math.abs(Math.sin(seed * 12.9898 + curHorse * 78.233)) % 1;
  if (curHorse >= 3) return 3;
  if (r < 0.55) return Math.min(3, curHorse + 1);
  if (r < 0.85) return Math.max(1, curHorse);
  return 3;
}

export function createGranaryHandlers(protocol) {
  return [
    {
      id: 31900,
      status: "implemented",
      note: "查询自己或目标玩家粮仓马车状态",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureGranaryState(ctx, db);
        const selfId = safePlayerBrief(ctx.player).id;
        const targetId = toNum(ctx.data?.i2d, 0) || selfId;
        const targetCart = db.granary.carts[String(targetId)] || db.granary.carts[String(selfId)];
        const isSelf = targetId === selfId || !targetCart;
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);

        const now = nowSec(ctx);
        const targetState = targetCart && targetCart.state === 1 && toNum(targetCart.arriveTime, 0) > 0 && now >= toNum(targetCart.arriveTime, 0)
          ? 2
          : targetCart?.state;

        const viewCart = isSelf
          ? {
              id: selfId,
              name: safePlayerBrief(ctx.player).name,
              serverId: SERVER_ID,
              state: st.state,
              security: st.security,
              horse: st.horse,
              arriveTime: st.arriveTime,
              show: buildShowStr(ctx.player),
            }
          : {
              ...targetCart,
              state: targetState,
            };

        return fillReply(protocol, 31900, {
          i2d: toInt64Str(viewCart.id),
          n2a3me: viewCart.name,
          s2e3rver_id: viewCart.serverId || SERVER_ID,
          s2t3ate: clampInt(viewCart.state, 0, 3),
          s2e3curity: clampInt(viewCart.security, 0, 100),
          t2r3ansport_times: clampInt(st.transportTimes, 0, 127),
          r2e3fresh_times: clampInt(st.refreshTimes, 0, 127),
          d2i3sturb_times: clampInt(st.disturbTimes, 0, 127),
          a2s3sist_times: clampInt(st.assistTimes, 0, 127),
          h2o3rse: clampInt(viewCart.horse, 1, 3),
          b2u3y_times: clampInt(st.buyTimes, 0, 127),
          t2i3me: toInt64Str(viewCart.arriveTime || 0),
          s2h3ow: viewCart.show || [],
          c2o3ol_time: toInt64Str(st.coolTime || 0),
        });
      },
    },
    {
      id: 31901,
      status: "implemented",
      note: "刷新马车品质（消耗免费/已购刷新次数）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureGranaryState(ctx, db);
        if (st.state === 1 || st.state === 2) {
          return fillReply(protocol, 31901, {
            c2o3de: 0,
            m2s3g: "运送中或待领奖时不可刷新马车",
            r2e3fresh_times: st.refreshTimes,
            b2u3y_times: st.buyTimes,
            h2o3rse: st.horse,
          });
        }
        if (st.horse >= 3) {
          return fillReply(protocol, 31901, {
            c2o3de: 0,
            m2s3g: "已是最高品质马车",
            r2e3fresh_times: st.refreshTimes,
            b2u3y_times: st.buyTimes,
            h2o3rse: st.horse,
          });
        }
        if (st.refreshTimes <= 0) {
          return fillReply(protocol, 31901, {
            c2o3de: 0,
            m2s3g: "刷新次数不足",
            r2e3fresh_times: st.refreshTimes,
            b2u3y_times: st.buyTimes,
            h2o3rse: st.horse,
          });
        }
        st.refreshTimes -= 1;
        st.horse = rollNextHorse(st.horse, nowSec(ctx) + st.buyTimes + st.refreshTimes + safePlayerBrief(ctx.player).id);
        syncSelfCartToDb(ctx, db, st);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31901, {
          c2o3de: 1,
          m2s3g: "ok",
          r2e3fresh_times: st.refreshTimes,
          b2u3y_times: st.buyTimes,
          h2o3rse: st.horse,
        });
      },
    },
    {
      id: 31902,
      status: "implemented",
      note: "购买马车刷新次数（客户端随后自动发 31901）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureGranaryState(ctx, db);
        if (st.state === 1 || st.state === 2) {
          return fillReply(protocol, 31902, {
            c2o3de: 0,
            m2s3g: "运送中或待领奖时不可购买刷新",
            r2e3fresh_times: st.refreshTimes,
            b2u3y_times: st.buyTimes,
            h2o3rse: st.horse,
          });
        }
        if (st.horse >= 3) {
          return fillReply(protocol, 31902, {
            c2o3de: 0,
            m2s3g: "已是最高品质马车",
            r2e3fresh_times: st.refreshTimes,
            b2u3y_times: st.buyTimes,
            h2o3rse: st.horse,
          });
        }
        const cost = getRefreshBuyCost(ctx.config, st.buyTimes + 1);
        if (!spendItems(ctx, cost)) {
          return fillReply(protocol, 31902, {
            c2o3de: 0,
            m2s3g: "货币不足",
            r2e3fresh_times: st.refreshTimes,
            b2u3y_times: st.buyTimes,
            h2o3rse: st.horse,
          });
        }
        st.buyTimes += 1;
        st.refreshTimes += 1;
        syncSelfCartToDb(ctx, db, st);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31902, {
          c2o3de: 1,
          m2s3g: "ok",
          r2e3fresh_times: st.refreshTimes,
          b2u3y_times: st.buyTimes,
          h2o3rse: st.horse,
        });
      },
    },
    {
      id: 31903,
      status: "implemented",
      note: "开始运送粮草",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureGranaryState(ctx, db);
        if (st.state === 1) {
          return fillReply(protocol, 31903, {
            c2o3de: 0,
            m2s3g: "正在运送中",
            s2t3ate: st.state,
            t2r3ansport_times: st.transportTimes,
            h2o3rse: st.horse,
            t2i3me: toInt64Str(st.arriveTime),
          });
        }
        if (st.state === 2) {
          return fillReply(protocol, 31903, {
            c2o3de: 0,
            m2s3g: "请先领取当前运送奖励",
            s2t3ate: st.state,
            t2r3ansport_times: st.transportTimes,
            h2o3rse: st.horse,
            t2i3me: toInt64Str(st.arriveTime),
          });
        }
        if (st.transportTimes <= 0) {
          return fillReply(protocol, 31903, {
            c2o3de: 0,
            m2s3g: "今日运送次数已用完",
            s2t3ate: st.state,
            t2r3ansport_times: st.transportTimes,
            h2o3rse: st.horse,
            t2i3me: toInt64Str(st.arriveTime),
          });
        }
        const hours = Math.max(1, toNum(getTransportConst(ctx.config, "h2o3rse_time", 2), 2));
        const initSec = toNum(getTransportConst(ctx.config, "s2e3curity", 100), 100);
        st.transportTimes -= 1;
        st.state = 1;
        st.security = initSec;
        st.arriveTime = nowSec(ctx) + hours * 3600;
        syncSelfCartToDb(ctx, db, st);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31903, {
          c2o3de: 1,
          m2s3g: "ok",
          s2t3ate: st.state,
          t2r3ansport_times: st.transportTimes,
          h2o3rse: st.horse,
          t2i3me: toInt64Str(st.arriveTime),
        });
      },
    },
    {
      id: 31904,
      status: "implemented",
      note: "扰乱(1)或襄助(2)其他玩家马车，修改安全度并发放奖励与记录日志",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureGranaryState(ctx, db);
        const selfBrief = safePlayerBrief(ctx.player);
        const targetId = toNum(ctx.data?.i2d, 0);
        const type = toNum(ctx.data?.t2y3pe, 0);
        const now = nowSec(ctx);

        if (type !== 1 && type !== 2) {
          return fillReply(protocol, 31904, {
            c2o3de: 0,
            m2s3g: "无效互动类型",
            t2y3pe: type,
            d2i3sturb_times: st.disturbTimes,
            a2s3sist_times: st.assistTimes,
            v2a3lue: 0,
            c2o3ol_time: toInt64Str(st.coolTime),
          });
        }
        if (!targetId || targetId === selfBrief.id) {
          return fillReply(protocol, 31904, {
            c2o3de: 0,
            m2s3g: "不能对自己互动",
            t2y3pe: type,
            d2i3sturb_times: st.disturbTimes,
            a2s3sist_times: st.assistTimes,
            v2a3lue: 0,
            c2o3ol_time: toInt64Str(st.coolTime),
          });
        }
        const target = db.granary.carts[String(targetId)];
        if (!target) {
          return fillReply(protocol, 31904, {
            c2o3de: 0,
            m2s3g: "目标马车不存在",
            t2y3pe: type,
            d2i3sturb_times: st.disturbTimes,
            a2s3sist_times: st.assistTimes,
            v2a3lue: 0,
            c2o3ol_time: toInt64Str(st.coolTime),
          });
        }
        if (st.coolTime > now) {
          return fillReply(protocol, 31904, {
            c2o3de: 0,
            m2s3g: "互动冷却中",
            t2y3pe: type,
            d2i3sturb_times: st.disturbTimes,
            a2s3sist_times: st.assistTimes,
            v2a3lue: 0,
            c2o3ol_time: toInt64Str(st.coolTime),
          });
        }

        const maxSec = toNum(getTransportConst(ctx.config, "m2a3x_security", 100), 100);
        let delta = 0;
        if (type === 1) {
          if (st.disturbTimes <= 0) {
            return fillReply(protocol, 31904, {
              c2o3de: 0,
              m2s3g: "扰乱次数不足",
              t2y3pe: type,
              d2i3sturb_times: st.disturbTimes,
              a2s3sist_times: st.assistTimes,
              v2a3lue: 0,
              c2o3ol_time: toInt64Str(st.coolTime),
            });
          }
          if (target.security <= 0) {
            return fillReply(protocol, 31904, {
              c2o3de: 0,
              m2s3g: "目标安全度已为0",
              t2y3pe: type,
              d2i3sturb_times: st.disturbTimes,
              a2s3sist_times: st.assistTimes,
              v2a3lue: 0,
              c2o3ol_time: toInt64Str(st.coolTime),
            });
          }
          const next = Math.max(0, target.security - SECURITY_STEP);
          delta = next - target.security;
          target.security = next;
          st.disturbTimes -= 1;
        } else {
          if (st.assistTimes <= 0) {
            return fillReply(protocol, 31904, {
              c2o3de: 0,
              m2s3g: "襄助次数不足",
              t2y3pe: type,
              d2i3sturb_times: st.disturbTimes,
              a2s3sist_times: st.assistTimes,
              v2a3lue: 0,
              c2o3ol_time: toInt64Str(st.coolTime),
            });
          }
          if (target.security >= maxSec) {
            return fillReply(protocol, 31904, {
              c2o3de: 0,
              m2s3g: "目标安全度已满",
              t2y3pe: type,
              d2i3sturb_times: st.disturbTimes,
              a2s3sist_times: st.assistTimes,
              v2a3lue: 0,
              c2o3ol_time: toInt64Str(st.coolTime),
            });
          }
          const next = Math.min(maxSec, target.security + SECURITY_STEP);
          delta = next - target.security;
          target.security = next;
          st.assistTimes -= 1;
        }

        const cdSec = Math.max(1, toNum(getTransportConst(ctx.config, "r2e3fresh_cd", 3), 3));
        st.coolTime = now + cdSec;
        target.updatedAt = now;
        if (!Array.isArray(target.receivedLogs)) target.receivedLogs = [];
        const logItem = {
          id: allocLogId(db),
          type,
          playerId: selfBrief.id,
          name: selfBrief.name,
          serverId: SERVER_ID,
          value: delta,
          time: now,
        };
        target.receivedLogs.unshift(logItem);
        if (target.receivedLogs.length > MAX_LOGS) target.receivedLogs.length = MAX_LOGS;

        grantItems(ctx, getInteractReward(ctx.config, type));
        syncSelfCartToDb(ctx, db, st);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);

        // 实时通知在线马车主人（安全度变更 31910 + 互动日志 31905）
        if (!target.isNpc && target.id !== selfBrief.id && ctx.hub && typeof ctx.hub.sendToPlayer === "function") {
          if (protocol.s1toc2.has(31910)) {
            ctx.hub.sendToPlayer(target.id, 31910, fillReply(protocol, 31910, {
              i2d: toInt64Str(target.id),
              s2e3curity: clampInt(target.security, 0, 100),
            }));
          }
          if (protocol.s1toc2.has(31905)) {
            ctx.hub.sendToPlayer(target.id, 31905, fillReply(protocol, 31905, {
              t2y3pe: type,
              i2n3teract_list: [{
                i2d: toNum(logItem.id, 1),
                p2l3ayer_id: toInt64Str(logItem.playerId),
                n2a3me: logItem.name || "",
                s2e3rver_id: logItem.serverId || SERVER_ID,
                v2a3lue: toNum(logItem.value, 0),
                t2i3me: toInt64Str(logItem.time),
              }],
            }));
          }
        }

        return fillReply(protocol, 31904, {
          c2o3de: 1,
          m2s3g: "ok",
          t2y3pe: type,
          d2i3sturb_times: st.disturbTimes,
          a2s3sist_times: st.assistTimes,
          v2a3lue: clampInt(delta, -128, 127),
          c2o3ol_time: toInt64Str(st.coolTime),
        });
      },
    },
    {
      id: 31905,
      status: "implemented",
      note: "查询粮仓互动日志（1=被扰乱, 2=被襄助）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureGranaryState(ctx, db);
        const type = toNum(ctx.data?.t2y3pe, 1);
        const selfId = String(safePlayerBrief(ctx.player).id);
        const logs = Array.isArray(db.granary.carts[selfId]?.receivedLogs)
          ? db.granary.carts[selfId].receivedLogs
          : st.receivedLogs || [];
        const filtered = logs
          .filter((l) => l.type === type)
          .sort((a, b) => toNum(b.time, 0) - toNum(a.time, 0))
          .map((l) => ({
            i2d: toNum(l.id, 1),
            p2l3ayer_id: toInt64Str(l.playerId),
            n2a3me: l.name || "",
            s2e3rver_id: l.serverId || SERVER_ID,
            v2a3lue: toNum(l.value, 0),
            t2i3me: toInt64Str(l.time),
          }));
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31905, {
          t2y3pe: type,
          i2n3teract_list: filtered,
        });
      },
    },
    {
      id: 31906,
      status: "implemented",
      note: "查询可互动的粮仓马车列表（真实玩家+NPC）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureGranaryState(ctx, db);
        const selfId = safePlayerBrief(ctx.player).id;
        const list = Object.values(db.granary.carts)
          .filter((c) => toNum(c.id, 0) !== selfId)
          .slice(0, 20)
          .map((c) => ({
            p2l3ayer_id: toInt64Str(c.id),
            n2a3me: c.name || "",
            p2l3atform: c.platform || "local",
            z2o3ne_id: c.zoneId || SERVER_ID,
            s2e3x: clampInt(c.sex, 0, 127),
            l2e3vel: Math.max(1, toNum(c.level, 1)),
            t2o3tal_fc: toInt64Str(c.fc || 10000),
            s2h3ow: Array.isArray(c.show) ? c.show : [],
            o2f3ficer: clampInt(c.officer, 0, 127),
            t2y3pe: c.isNpc ? 0 : 1,
            s2e3curity: clampInt(c.security, 0, 100),
            c2o3ol_time: toInt64Str(st.coolTime || 0),
          }));
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31906, { l2i3st: list });
      },
    },
    {
      id: 31908,
      status: "implemented",
      note: "领取粮仓运送奖励（按安全度百分比结算）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureGranaryState(ctx, db);
        if (st.state !== 2) {
          return fillReply(protocol, 31908, {
            c2o3de: 0,
            m2s3g: st.state === 1 ? "运送尚未完成" : "当前没有可领取的奖励",
            s2t3ate: st.state,
          });
        }
        const openDay = readOpenDay(ctx);
        const pct = getSecurityPct(ctx.config, st.security);
        const base = getHorseReward(ctx.config, st.horse, openDay);
        const scaled = base
          .map((it) => ({ id: it.id, num: Math.max(1, Math.ceil((it.num * pct) / 100)) }))
          .filter((it) => it.num > 0);
        grantItems(ctx, scaled);

        const initSec = toNum(getTransportConst(ctx.config, "s2e3curity", 100), 100);
        st.state = 3;
        st.horse = 1;
        st.security = initSec;
        st.arriveTime = 0;
        syncSelfCartToDb(ctx, db, st);
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31908, {
          c2o3de: 1,
          m2s3g: "ok",
          s2t3ate: st.state,
        });
      },
    },
    {
      id: 31909,
      status: "implemented",
      note: "粮仓求助分享前置校验与冷却记录（通过后客户端按 granaryctrl.ts 调用 11615 聊天分享）",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureGranaryState(ctx, db);
        const channel = clampInt(ctx.data?.c2h3annel, 0, 255);
        if (!VALID_HELP_CHANNELS.has(channel)) {
          return fillReply(protocol, 31909, {
            c2h3annel: channel,
            c2o3de: 0,
            m2s3g: "无效频道",
          });
        }
        if (channel === 4 && safePlayerBrief(ctx.player).guildId <= 0) {
          return fillReply(protocol, 31909, {
            c2h3annel: channel,
            c2o3de: 0,
            m2s3g: "尚未加入公会",
          });
        }
        const maxSec = toNum(getTransportConst(ctx.config, "m2a3x_security", 100), 100);
        if (st.security >= maxSec) {
          return fillReply(protocol, 31909, {
            c2h3annel: channel,
            c2o3de: 0,
            m2s3g: "当前安全度已满",
          });
        }
        const now = nowSec(ctx);
        const cdSec = Math.max(1, toNum(getTransportConst(ctx.config, "r2e3fresh_cd", 3), 3));
        if (toNum(st.lastHelpTime, 0) > 0 && now - toNum(st.lastHelpTime, 0) < cdSec) {
          return fillReply(protocol, 31909, {
            c2h3annel: channel,
            c2o3de: 0,
            m2s3g: "求助冷却中",
          });
        }
        st.lastHelpTime = now;
        st.helpChannel = channel;
        saveGlobalDb(ctx.store, acc);
        savePlayer(ctx);
        return fillReply(protocol, 31909, {
          c2h3annel: channel,
          c2o3de: 1,
          m2s3g: "ok",
        });
      },
    },
    {
      id: 31910,
      status: "implemented",
      note: "查询自己粮仓马车当前安全度",
      fn(ctx) {
        const { acc, db } = loadLandDb(ctx.store);
        const st = ensureGranaryState(ctx, db);
        const selfId = safePlayerBrief(ctx.player).id;
        saveGlobalDb(ctx.store, acc);
        return fillReply(protocol, 31910, {
          i2d: toInt64Str(selfId),
          s2e3curity: clampInt(st.security, 0, 100),
        });
      },
    },
  ];
}

/** 周期调度任务（每 30s）：结算已到达粮仓马车（state 1 -> 2）并通过 hub 实时推送 31900。 */
export function runLandSchedulerTick(tickCtx) {
  const { store, protocol, hub } = tickCtx || {};
  if (!store || !protocol) return { arrivedCarts: 0 };
  const now = toNum(tickCtx.nowSec, Math.floor(Date.now() / 1000));
  const { acc, db } = loadLandDb(store);
  let dirty = false;
  let arrivedCarts = 0;

  for (const cart of Object.values(db.granary?.carts || {})) {
    if (!cart || cart.isNpc) continue;
    if (cart.state === 1 && toNum(cart.arriveTime, 0) > 0 && now >= toNum(cart.arriveTime, 0)) {
      cart.state = 2;
      cart.updatedAt = now;
      dirty = true;
      arrivedCarts++;
      let pSt = null;
      if (typeof store.getPlayer === "function") {
        const p = store.getPlayer(cart.id);
        pSt = p?.state?.slg?.land?.granary;
        if (pSt) {
          pSt.state = 2;
          store.savePlayer?.(p);
        }
      }
      if (hub && typeof hub.sendToPlayer === "function" && protocol.s1toc2.has(31900)) {
        hub.sendToPlayer(cart.id, 31900, fillReply(protocol, 31900, {
          i2d: toInt64Str(cart.id),
          n2a3me: cart.name || "",
          s2e3rver_id: cart.serverId || SERVER_ID,
          s2t3ate: 2,
          s2e3curity: clampInt(cart.security, 0, 100),
          t2r3ansport_times: clampInt(pSt?.transportTimes ?? 0, 0, 127),
          r2e3fresh_times: clampInt(pSt?.refreshTimes ?? 0, 0, 127),
          d2i3sturb_times: clampInt(pSt?.disturbTimes ?? 0, 0, 127),
          a2s3sist_times: clampInt(pSt?.assistTimes ?? 0, 0, 127),
          h2o3rse: clampInt(cart.horse, 1, 3),
          b2u3y_times: clampInt(pSt?.buyTimes ?? 0, 0, 127),
          t2i3me: toInt64Str(cart.arriveTime || 0),
          s2h3ow: cart.show || [],
          c2o3ol_time: toInt64Str(pSt?.coolTime || 0),
        }));
      }
    }
  }
  if (dirty) saveGlobalDb(store, acc);
  return { arrivedCarts };
}
