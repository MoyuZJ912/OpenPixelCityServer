// 塔防关卡、挂机扫荡、体力、排行榜、礼包商店、宝石抽奖与活动状态（towerdefctrl.ts）。
// 覆盖 14 个协议：32240-32246, 32265-32266, 32270-32272, 32275, 32281。
import { registerHandlers } from "../ext-helpers.js";
import {
  HANDLER_PATH,
  TD_LIMITS,
  toNum,
  clampInt,
  fillReply,
  nowMs,
  nowSec,
  savePlayer,
  readConfig,
  parseGoodsStr,
  grantItems,
  spendItems,
  safePlayerBrief,
  parseTupleTimeSec,
  ensureTdState,
  getTdConst,
  getPowerNextTime,
  grantTdExp,
  pushTdAttrUpdate,
  computePassiveIds,
  getGemPool,
  rollGemExattr,
  nextRand,
  addUniqueTdBagItem,
  recordTdRank,
  getSortedTdPersonalRanks,
  getSortedTdGuildRanks,
} from "./helpers.js";

function getStageCfg(config, stageId) {
  return readConfig(config, "td_main_cfg")?.["2"]?.[String(toNum(stageId, 0))] || null;
}

function getStageChallengeCost(config, stageCfg) {
  const type = toNum(stageCfg?.guard_type, 1);
  if (type === 2) return toNum(getTdConst(config, "challenge_cost1", 10), 10);
  return toNum(getTdConst(config, "challenge_cost", 5), 5);
}

function buildStageListReply(td) {
  return Object.values(td.stages)
    .sort((a, b) => toNum(a.id, 0) - toNum(b.id, 0))
    .map((st) => ({
      id: toNum(st.id, 0),
      pass_status: clampInt(st.pass_status, 0, 3),
      award_ids: (Array.isArray(st.award_ids) ? st.award_ids : []).map((aid) => ({ award_id: toNum(aid, 0) })),
    }));
}

function pickLotteryGem(config, td, guaranteePurpleOrBetter = false) {
  const pool = getGemPool(config);
  if (pool.length === 0) return { id: 35200001, color: 2, subClass: 1 };
  // 权重：绿 55、蓝 30、紫 10、金 4、红 1（十连保底紫+）
  const filtered = guaranteePurpleOrBetter ? pool.filter((g) => g.color >= 4) : pool;
  const src = filtered.length > 0 ? filtered : pool;
  const colorWeight = { 2: 55, 3: 30, 4: 10, 5: 4, 6: 1, 7: 1 };
  const totalW = src.reduce((s, g) => s + (colorWeight[g.color] || 1), 0);
  let r = nextRand(td) * totalW;
  for (const g of src) {
    r -= colorWeight[g.color] || 1;
    if (r <= 0) return g;
  }
  return src[0];
}

export function registerTdStage(dispatch, protocol) {
  const defs = [
    {
      id: 32240,
      status: "implemented",
      note: "塔防关卡、体力恢复、挂机扫荡状态总览",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const td = ensureTdState(ctx.player, ctx.config, ms);
        return fillReply(ctx.proto, 32240, {
          stage_id: td.stageId,
          power: td.power,
          power_next_time: getPowerNextTime(td, ctx.config, sec),
          auto_sign: td.autoSign ? 1 : 0,
          auto_times: td.autoTimes,
          buy_auto_times: td.buyAutoTimes,
          auto_start_sec: td.autoStartSec,
          stage_list: buildStageListReply(td),
          buff_refresh_times: td.buffRefreshTimes,
          box_refresh_times: td.boxRefreshTimes,
          dun_stage_id: td.dunStageId,
          dun_stage_list: td.dunStages.map((id) => ({ id: toNum(id, 0) })),
        });
      },
    },
    {
      id: 32241,
      status: "implemented",
      note: "进入塔防关卡战斗（校验解锁与体力、扣体力、下发出战英雄属性）",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const td = ensureTdState(ctx.player, ctx.config, ms);
        const stageId = toNum(ctx.data.stage_id, td.stageId);
        const stCfg = getStageCfg(ctx.config, stageId);
        if (!stCfg) {
          return fillReply(ctx.proto, 32241, { code: 0, msg: "关卡不存在", stage_id: stageId, power: td.power, heroes: [], check_val: 0 });
        }
        const gType = toNum(stCfg.guard_type, 1);
        const curCap = gType === 2 ? td.dunStageId : td.stageId;
        if (stageId > curCap) {
          return fillReply(ctx.proto, 32241, { code: 0, msg: "前置关卡未通关", stage_id: stageId, power: td.power, heroes: [], check_val: 0 });
        }
        const cost = getStageChallengeCost(ctx.config, stCfg);
        if (td.power < cost) {
          return fillReply(ctx.proto, 32241, { code: 0, msg: "夏日秘药（体力）不足", stage_id: stageId, power: td.power, heroes: [], check_val: 0 });
        }
        const maxPower = TD_LIMITS.maxPower(ctx.config);
        const wasFull = td.power >= maxPower;
        td.power -= cost;
        if (wasFull && td.power < maxPower) td.powerAtSec = sec;
        const checkVal = ((sec * 131 + stageId) & 0x7fffffff) || 1;
        td.activeBattle = { stageId, startedAt: sec, cost, checkVal };

        const passiveIds = computePassiveIds(td, ctx.config).map((passive_id) => ({ passive_id }));
        const heroes = [{
          id: 1,
          unit_id: toNum(td.heroId, 115040),
          exattr: td.lastAttrs || [],
          skiattr: Object.values(td.skillSlots).filter((v) => toNum(v, 0) > 0).map((sid) => ({
            mitem_ski: toNum(sid, 0),
            ski_exattr: [],
          })),
          passive_ids: passiveIds,
        }];
        savePlayer(ctx);
        return fillReply(ctx.proto, 32241, {
          code: 1,
          msg: "ok",
          stage_id: stageId,
          power: td.power,
          heroes,
          check_val: checkVal,
        });
      },
    },
    {
      id: 32242,
      status: "implemented",
      note: "结算塔防关卡战斗（更新通关星级、推进关卡、发放首通/经验、更新全服榜并推 32276）",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const td = ensureTdState(ctx.player, ctx.config, ms);
        let parsed = {};
        if (typeof ctx.data.data === "string" && ctx.data.data.trim()) {
          try {
            const raw = JSON.parse(ctx.data.data);
            parsed = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {};
          } catch {
            return fillReply(ctx.proto, 32242, { code: 0, msg: "结算数据格式错误" });
          }
        }
        const won = toNum(parsed.status, 0) === 1;
        const reqStageId = toNum(parsed.stage_id, 0);
        if (!td.activeBattle) {
          if (won || reqStageId > 0) {
            return fillReply(ctx.proto, 32242, { code: 0, msg: "当前无进行中的塔防战斗" });
          }
          return fillReply(ctx.proto, 32242, { code: 1, msg: "ok" });
        }
        const stageId = reqStageId > 0 ? reqStageId : toNum(td.activeBattle.stageId, 0);
        if (stageId !== toNum(td.activeBattle.stageId, 0)) {
          return fillReply(ctx.proto, 32242, { code: 0, msg: "结算关卡与当前战斗不符" });
        }
        const stCfg = getStageCfg(ctx.config, stageId);
        if (!stCfg) {
          td.activeBattle = null;
          savePlayer(ctx);
          return fillReply(ctx.proto, 32242, { code: 0, msg: "结算关卡不存在" });
        }
        const maxWave = Math.max(1, toNum(stCfg.max_wave, 20));
        const wave = toNum(parsed.weave ?? parsed.wave, won ? maxWave : 0);
        const hp = toNum(parsed.hp, won ? 100 : 0);
        const maxHp = Math.max(1, toNum(parsed.maxhp, 100));

        let passStatus = 0;
        if (won) {
          passStatus = hp >= maxHp ? 3 : 2;
        } else if (wave >= Math.ceil(maxWave / 2)) {
          passStatus = 1;
        }

        const key = String(stageId);
        const rec = td.stages[key] || { id: stageId, pass_status: 0, award_ids: [] };
        const prevStatus = toNum(rec.pass_status, 0);
        if (passStatus > prevStatus) rec.pass_status = passStatus;
        td.stages[key] = rec;

        const gType = toNum(stCfg.guard_type, 1);
        if (won) {
          const nextId = toNum(stCfg.n2e3xt_guard, 0);
          if (gType === 2) {
            if (!td.dunStages.includes(stageId)) td.dunStages.push(stageId);
            if (nextId > td.dunStageId) td.dunStageId = nextId;
            if (prevStatus < 2) {
              grantItems(ctx, parseGoodsStr(stCfg.pass_reward));
            }
          } else {
            if (nextId > td.stageId) td.stageId = nextId;
            const showRw = parseGoodsStr(stCfg.show_reward);
            if (showRw.length > 0) grantItems(ctx, showRw);
          }
          const staminaCost = toNum(td.activeBattle?.cost, getStageChallengeCost(ctx.config, stCfg));
          const expPerStamina = Math.max(1, toNum(getTdConst(ctx.config, "stamina_to_exp", 5), 5));
          const expRes = grantTdExp(ctx, td, staminaCost * expPerStamina);
          ctx.send(32276, fillReply(ctx.proto, 32276, { lev: expRes.lev, exp: expRes.exp }));
          if (expRes.leveledUp) pushTdAttrUpdate(ctx, td);
          recordTdRank(ctx.store, ctx.player, td, ms);
        }
        td.activeBattle = null;
        savePlayer(ctx);
        return fillReply(ctx.proto, 32242, { code: 1, msg: "ok" });
      },
    },
    {
      id: 32243,
      status: "implemented",
      note: "领取关卡星级里程碑奖励（幂等记录 award_ids）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const stageId = toNum(ctx.data.stage_id, 0);
        const rec = td.stages[String(stageId)];
        if (!rec || toNum(rec.pass_status, 0) < 1) {
          return fillReply(ctx.proto, 32243, { code: 0, msg: "关卡尚未达成领奖条件", stage_id: stageId });
        }
        const stCfg = getStageCfg(ctx.config, stageId);
        if (!Array.isArray(rec.award_ids)) rec.award_ids = [];
        const claimed = new Set(rec.award_ids.map((n) => toNum(n, 0)));
        const toGrant = [];
        let newlyAdded = 0;
        for (let idx = 1; idx <= rec.pass_status; idx++) {
          if (claimed.has(idx)) continue;
          claimed.add(idx);
          rec.award_ids.push(idx);
          newlyAdded += 1;
          if (idx === 1) toGrant.push(...parseGoodsStr(stCfg?.half_reward));
          else if (idx === 2) toGrant.push(...parseGoodsStr(stCfg?.f2i3rst_reward));
          else if (idx === 3) toGrant.push(...parseGoodsStr(stCfg?.perfect_reward));
        }
        if (newlyAdded === 0) {
          return fillReply(ctx.proto, 32243, { code: 0, msg: "奖励已领取", stage_id: stageId });
        }
        if (toGrant.length > 0) grantItems(ctx, toGrant);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32243, { code: 1, msg: "ok", stage_id: stageId });
      },
    },
    {
      id: 32244,
      status: "implemented",
      note: "挂机领奖（sign=1）或快速扫荡（sign=2，扣除 auto_times）",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const td = ensureTdState(ctx.player, ctx.config, ms);
        const sign = toNum(ctx.data.sign, 0);
        if (sign !== 1 && sign !== 2) {
          return fillReply(ctx.proto, 32244, { code: 0, msg: "参数无效" });
        }
        const stCfg = getStageCfg(ctx.config, td.stageId) || getStageCfg(ctx.config, 1001);
        const baseHang = parseGoodsStr(stCfg?.h2a3ng_up);
        const fallbackHang = baseHang.length > 0 ? baseHang : [{ id: 36000002, num: 50 }, { id: 36000011, num: 10 }];

        if (sign === 2) {
          if (td.autoTimes <= 0) {
            return fillReply(ctx.proto, 32244, { code: 0, msg: "今日快速扫荡次数已用完" });
          }
          td.autoTimes -= 1;
          const mult = Math.max(1, Math.min(24, Math.floor(toNum(getTdConst(ctx.config, "rapid_times", 100), 100) / 25)));
          grantItems(ctx, fallbackHang.map((it) => ({ id: it.id, num: it.num * mult })));
          savePlayer(ctx);
          return fillReply(ctx.proto, 32244, { code: 1, msg: "ok" });
        }

        const maxSec = TD_LIMITS.hangUpMaxHours(ctx.config) * 3600;
        const rawElapsed = Math.max(0, sec - toNum(td.autoStartSec, sec));
        const elapsed = Math.min(maxSec, rawElapsed);
        const units = Math.floor(elapsed / 600);
        if (units <= 0) {
          return fillReply(ctx.proto, 32244, { code: 0, msg: "挂机时间不足10分钟，暂无可领奖励" });
        }
        grantItems(ctx, fallbackHang.map((it) => ({ id: it.id, num: it.num * units })));
        td.autoStartSec = rawElapsed >= maxSec ? sec : toNum(td.autoStartSec, sec) + units * 600;
        savePlayer(ctx);
        return fillReply(ctx.proto, 32244, { code: 1, msg: "ok" });
      },
    },
    {
      id: 32245,
      status: "implemented",
      note: "购买快速扫荡次数（校验 daily limit 并按 buy_times_cost 扣费）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const num = clampInt(ctx.data.num, 0, 1000);
        if (num <= 0) {
          return fillReply(ctx.proto, 32245, { code: 0, msg: "购买数量无效", auto_times: td.autoTimes, buy_auto_times: td.buyAutoTimes });
        }
        const maxBuy = TD_LIMITS.rapidMaxTimes(ctx.config);
        if (td.buyAutoTimes + num > maxBuy) {
          return fillReply(ctx.proto, 32245, { code: 0, msg: "超出今日可购买次数上限", auto_times: td.autoTimes, buy_auto_times: td.buyAutoTimes });
        }
        const unitCost = parseGoodsStr(getTdConst(ctx.config, "buy_times_cost", "[{1,100}]"));
        const totalCost = unitCost.map((c) => ({ id: c.id, num: c.num * num }));
        if (totalCost.length > 0 && !spendItems(ctx, totalCost)) {
          return fillReply(ctx.proto, 32245, { code: 0, msg: "货币不足", auto_times: td.autoTimes, buy_auto_times: td.buyAutoTimes });
        }
        td.buyAutoTimes += num;
        td.autoTimes += num;
        savePlayer(ctx);
        return fillReply(ctx.proto, 32245, {
          code: 1,
          msg: "ok",
          auto_times: td.autoTimes,
          buy_auto_times: td.buyAutoTimes,
        });
      },
    },
    {
      id: 32246,
      status: "implemented",
      note: "使用夏日秘药补充塔防体力（校验 max_power）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const num = clampInt(ctx.data.num, 0, 1000);
        if (num <= 0) {
          return fillReply(ctx.proto, 32246, { code: 0, msg: "数量无效", power: td.power });
        }
        const maxPower = TD_LIMITS.maxPower(ctx.config);
        if (td.power + num > maxPower) {
          return fillReply(ctx.proto, 32246, { code: 0, msg: "体力已达上限", power: td.power });
        }
        const unitCost = parseGoodsStr(getTdConst(ctx.config, "tlbuy_cost", "{36000000,1}"));
        const totalCost = unitCost.map((c) => ({ id: c.id, num: c.num * num }));
        if (totalCost.length > 0 && !spendItems(ctx, totalCost)) {
          return fillReply(ctx.proto, 32246, { code: 0, msg: "夏日秘药不足", power: td.power });
        }
        td.power += num;
        if (td.power >= maxPower) td.powerAtSec = nowSec(ctx);
        savePlayer(ctx);
        return fillReply(ctx.proto, 32246, { code: 1, msg: "ok", power: td.power });
      },
    },
    {
      id: 32265,
      status: "implemented",
      note: "塔防个人关卡排行榜（全服持久化 __xk_towerdef_system__）",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const td = ensureTdState(ctx.player, ctx.config, ms);
        recordTdRank(ctx.store, ctx.player, td, ms);
        const { list, pos } = getSortedTdPersonalRanks(ctx.store, ctx.player?.id);
        return fillReply(ctx.proto, 32265, {
          rank_list: list,
          pos,
          my_stage_id: td.stageId,
          period_id: td.periodId,
        });
      },
    },
    {
      id: 32266,
      status: "implemented",
      note: "塔防公会排行榜（按全服个人成绩汇总）",
      fn: (ctx) => {
        const brief = safePlayerBrief(ctx.player);
        const { list, pos, score } = getSortedTdGuildRanks(ctx.store, brief.guildId);
        return fillReply(ctx.proto, 32266, {
          rank_list: list,
          pos,
          score,
        });
      },
    },
    {
      id: 32270,
      status: "implemented",
      note: "塔防礼包列表（驱动自 td_rank_cfg[4]，支持每日重置）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const tbl = readConfig(ctx.config, "td_rank_cfg")?.["4"] || {};
        const list = Object.values(tbl)
          .sort((a, b) => toNum(a?.i2d, 0) - toNum(b?.i2d, 0))
          .map((row) => {
            const gid = toNum(row?.i2d, 0);
            const limit = Math.max(1, toNum(row?.is_buy, 1));
            return {
              gift_id: gid,
              limit,
              count: toNum(td.gifts[String(gid)], 0),
              reset_type: toNum(row?.d2a3ily_reset, 0) ? 1 : 0,
            };
          });
        return fillReply(ctx.proto, 32270, { list });
      },
    },
    {
      id: 32271,
      status: "implemented",
      note: "购买塔防免费/货币礼包（校验限购与非直充项，扣费发奖）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const giftId = toNum(ctx.data.gift_id, 0);
        const row = readConfig(ctx.config, "td_rank_cfg")?.["4"]?.[String(giftId)];
        if (!row) {
          return fillReply(ctx.proto, 32271, { code: 0, msg: "礼包不存在", gift_id: giftId });
        }
        if (toNum(row.c2h3arge, 0) > 0) {
          return fillReply(ctx.proto, 32271, { code: 0, msg: "该礼包需通过充值购买", gift_id: giftId });
        }
        const limit = Math.max(1, toNum(row.is_buy, 1));
        const bought = toNum(td.gifts[String(giftId)], 0);
        if (bought >= limit) {
          return fillReply(ctx.proto, 32271, { code: 0, msg: "已达限购次数", gift_id: giftId });
        }
        const cost = parseGoodsStr(row.l2o3ss).filter((c) => c.num > 0);
        if (cost.length > 0 && !spendItems(ctx, cost)) {
          return fillReply(ctx.proto, 32271, { code: 0, msg: "购买货币不足", gift_id: giftId });
        }
        const goods = parseGoodsStr(row.g2o3ods);
        if (goods.length > 0) grantItems(ctx, goods);
        td.gifts[String(giftId)] = bought + 1;
        savePlayer(ctx);
        return fillReply(ctx.proto, 32271, { code: 1, msg: "ok", gift_id: giftId });
      },
    },
    {
      id: 32272,
      status: "implemented",
      note: "塔防局内刷新次数查询",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        return fillReply(ctx.proto, 32272, {
          buff_refresh_times: td.buffRefreshTimes,
          box_refresh_times: td.boxRefreshTimes,
        });
      },
    },
    {
      id: 32275,
      status: "implemented",
      note: "塔防宝石抽奖（type=1 单抽 / type=2 十连保底紫+，真实扣钻并写入背包）",
      fn: (ctx) => {
        const td = ensureTdState(ctx.player, ctx.config, nowMs(ctx));
        const type = toNum(ctx.data.type, 1);
        if (type !== 1 && type !== 2) {
          return fillReply(ctx.proto, 32275, { code: 0, msg: "抽奖类型无效", type });
        }
        const lotCfg = readConfig(ctx.config, "td_stone_lottery_cfg")?.["1"] || {};
        const costKey = type === 2 ? "ten_cost" : "one_cost";
        const defaultCost = type === 2 ? [{ id: 36000003, num: 1000 }] : [{ id: 36000003, num: 100 }];
        const parsedCost = parseGoodsStr(lotCfg[costKey]?.v2a3l);
        const cost = parsedCost.length > 0 ? parsedCost : defaultCost;
        if (!spendItems(ctx, cost)) {
          return fillReply(ctx.proto, 32275, { code: 0, msg: "夏日钻石不足", type });
        }
        const draws = type === 2 ? 10 : 1;
        const results = [];
        let gotHigh = false;
        for (let i = 0; i < draws; i++) {
          const guarantee = type === 2 && i === draws - 1 && !gotHigh;
          const gem = pickLotteryGem(ctx.config, td, guarantee);
          if (gem.color >= 4) gotHigh = true;
          const ex = rollGemExattr(ctx.config, gem.subClass, gem.color, td, 0);
          const item = addUniqueTdBagItem(ctx, gem.id, ex, 1);
          results.push({ uid: toNum(item?.i2d, 0), base_id: gem.id, color: gem.color });
        }
        td.lotteryCount = toNum(td.lotteryCount, 0) + draws;
        td.lotteryHistory.unshift(...results);
        if (td.lotteryHistory.length > 50) td.lotteryHistory.length = 50;
        savePlayer(ctx);
        return fillReply(ctx.proto, 32275, { code: 1, msg: "ok", type });
      },
    },
    {
      id: 32281,
      status: "implemented",
      note: "塔防活动开启状态（优先使用 td_main_cfg[5] 结束时间；过期后持久化本地 30 天滚动赛季）",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const td = ensureTdState(ctx.player, ctx.config, ms);
        const row = readConfig(ctx.config, "td_main_cfg")?.["5"]?.["1"];
        const cfgEnd = parseTupleTimeSec(row?.e2n3d_time, 0);
        let endTime = cfgEnd;
        if (endTime <= sec) {
          if (toNum(td.activityEndTime, 0) > sec) {
            endTime = td.activityEndTime;
          } else {
            endTime = sec + 30 * 24 * 3600;
            td.activityEndTime = endTime;
            savePlayer(ctx);
          }
        }
        return fillReply(ctx.proto, 32281, { status: 1, end_time: endTime });
      },
    },
  ];
  return registerHandlers(dispatch, protocol, defs, HANDLER_PATH);
}
