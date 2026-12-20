// 主城 arch 怪 13417 击杀结算（group-assignment: battle）。
//
// 13414/13415/13416 读协议在 core/monster.js。客户端在 12015 成功后自动发送
// 13417；本文件校验引导与击杀状态，发放 g2a3in/经验，推进主线 type=82 与
// guide 的 kill_arch_mon 计数，先回 13417 再推 13418/11101/13415。
import { parseGain, toInt } from "../core/state.js";
import { ensureGuideState } from "../guide-engine.js";
import { recordProgressionEvent } from "../progression.js";
import { playerInfo } from "../core/player.js";
import { _internal as mainlineInternal } from "./mainline.js";
import {
  ensureArchState,
  isKilled,
  conditionGuide,
  guideDone,
  monsterRows,
  monsterArea,
  saveMonsterState,
} from "../core/monster.js";
import { areaUnlockedSet } from "../core/area.js";

const PATH = "systems/battle/arch-monster.js";
const ADM_MONS_BATTLE_TYPE = 34; // 13418 battle report enum: bc1eBzZdTp.admMons

export default {
  register(dispatch) {
    dispatch.register(13417, (ctx) => {
      const id = toInt(ctx.data && ctx.data.id, 0);
      if (!ctx.player) return { c2o3de: 0, m2s3g: "角色未登录", id };
      const rows = monsterRows(ctx.config);
      const row = rows[String(id)];
      if (!row) return { c2o3de: 0, m2s3g: "魔兽不存在", id };

      const { guides } = ensureGuideState(ctx.player);
      const { st } = ensureArchState(ctx.player);
      const { set: areas, changed: areaChanged } = areaUnlockedSet(ctx.player, ctx.config);
      if (areaChanged) saveMonsterState(ctx);
      const area = monsterArea(row);
      if (area > 0 && !areas.has(area)) {
        return { c2o3de: 0, m2s3g: "区域尚未解锁，魔兽未开放", id };
      }
      if (isKilled(st, id)) return { c2o3de: 0, m2s3g: "魔兽已被击杀", id };
      const need = conditionGuide(row);
      if (need > 0 && !guideDone(guides, need)) {
        return { c2o3de: 0, m2s3g: "引导未完成，魔兽尚未开放", id };
      }

      const gains = parseGain(String(row.g2a3in || ""))
        .map((gain) => ({ id: toInt(gain.id, 0), num: toInt(gain.num, 0) }))
        .filter((gain) => gain.id > 0 && gain.num > 0);
      let levels = {
        oldLevel: toInt(ctx.player.level, 1),
        oldExp: 0,
        level: toInt(ctx.player.level, 1),
        exp: 0,
      };
      try {
        const current = mainlineInternal.grantRewardAndLevel(ctx, gains);
        if (current) levels = current;
      } catch {
        // Reward/level failure must not miss the kill itself; 13418 still reports the kill.
      }
      st.killed[String(id)] = 1;
      saveMonsterState(ctx);

      const response = { c2o3de: 1, m2s3g: "ok", id };
      if (typeof ctx.reply === "function") ctx.reply(response);
      else if (typeof ctx.send === "function") ctx.send(13417, response);

      if (typeof ctx.send === "function") {
        const replayId = Math.trunc(Number(ctx.now) || Date.now()) * 1000 + id;
        ctx.send(13418, {
          id,
          r2e3sult: 1,
          r2e3ward: gains.map((gain) => ({ b2a3se_id: gain.id, n2u3m: gain.num })),
          r2e3play_id: replayId,
          b2a3ttle_type: ADM_MONS_BATTLE_TYPE,
          r2e3sult1: 1,
          r2o3und_end: 1,
          r2o3und_max: 1,
          l2e3v: toInt(levels.level, 1),
          e2x3p: toInt(levels.exp, 0),
          old_l2e3v: toInt(levels.oldLevel, 1),
          old_e2x3p: toInt(levels.oldExp, 0),
        });
        try {
          const info = playerInfo(ctx);
          if (info) ctx.send(11101, info);
        } catch { /* refresh push must not fail the fight */ }
      }

      try {
        recordProgressionEvent(ctx, 82, 1);
      } catch {
        // Progression refresh is a side effect; the kill already succeeded.
      }

      if (typeof ctx.send === "function") {
        // sign=3 从存活组移除并加入已击杀组，同时刷新引导目标。
        ctx.send(13415, { sign: 3, list: [{ id }] });
      }
      return null;
    }, {
      status: "partial",
      path: PATH,
      note: "主城怪 13417：校验区域解锁+引导+未击杀，确定性战斗结算、发 g2a3in/经验、记录击杀、推进主线82/引导kill、推13418/11101/13415；真实队伍战斗未实现",
    });
  },
};
