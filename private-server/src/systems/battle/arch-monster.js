// 主城 arch 怪 13417 击杀结算（group-assignment: battle）。
//
// 13414/13415/13416 读协议在 core/monster.js。客户端在 12015 成功后自动发送
// 13417；本文件校验引导与击杀状态，发放 g2a3in/经验，推进主线 type=82 与
// guide 的 kill_arch_mon 计数，先回 13417 再推 13418/11101/13415。
import { parseGain, pushPlayerLevelUp, toInt } from "../core/state.js";
import { ensureGuideState } from "../guide-engine.js";
import { recordProgressionEvent } from "../progression.js";
import { playerInfo } from "../core/player.js";
import { _internal as mainlineInternal } from "./mainline.js";
import {
  ensureArchState,
  isKilled,
  monsterGuideSatisfied,
  claimedGuideTasks,
  monsterRows,
  monsterArea,
  monsterFc,
  saveMonsterState,
} from "../core/monster.js";
import { areaUnlockedSet } from "../core/area.js";
import { i64 } from "./common.js";
import { simulateBattle, build30001Packet, normalizeMonsterBaseId } from "./engine.js";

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
      if (!monsterGuideSatisfied(guides, row, claimedGuideTasks(ctx.player))) {
        return { c2o3de: 0, m2s3g: "引导未完成，魔兽尚未开放", id };
      }

      const rawFc = Math.max(100, monsterFc(row));
      const isGuideMon = id === 6 || id === 7;
      // 教程引导怪（6/7）压低敌方战力并保底通关，避免新号卡引导；其余怪按 exp 代理战力折算后走真实回合制战斗。
      const enemyFc = isGuideMon
        ? Math.min(500, Math.max(150, Math.round(rawFc * 0.1)))
        : Math.max(300, Math.round(rawFc * 0.15));
      const replayId = (toInt(ctx.player.id, 1) * 100057 + (toInt(ctx.serverNow, Math.floor(Date.now() / 1000)) % 1000003) + id) % 4294967296;
      const sim = simulateBattle({
        player: ctx.player,
        config: ctx.config,
        enemyFc,
        monId: normalizeMonsterBaseId(ctx.config, toInt(row.mid, 0)),
        enemyName: `魔兽${id}`,
        playId: replayId,
        battleType: ADM_MONS_BATTLE_TYPE,
        lineupType: 54, // bc1eBzTp.admMons
      });
      const win = isGuideMon ? true : sim.win;

      const gains = win
        ? parseGain(String(row.g2a3in || ""))
            .map((gain) => ({ id: toInt(gain.id, 0), num: toInt(gain.num, 0) }))
            .filter((gain) => gain.id > 0 && gain.num > 0)
        : [];
      let levels = {
        oldLevel: toInt(ctx.player.level, 1),
        oldExp: 0,
        level: toInt(ctx.player.level, 1),
        exp: 0,
      };
      if (win) {
        try {
          const current = mainlineInternal.grantRewardAndLevel(ctx, gains);
          if (current) levels = current;
        } catch {
          // Reward/level failure must not miss the kill itself; 13418 still reports the kill.
        }
        st.killed[String(id)] = 1;
        saveMonsterState(ctx);
      }

      const response = { c2o3de: 1, m2s3g: win ? "ok" : "战斗失败", id };
      if (typeof ctx.reply === "function") ctx.reply(response);
      else if (typeof ctx.send === "function") ctx.send(13417, response);

      if (typeof ctx.send === "function") {
        // 先推 30001 启动逐回合战斗动画，再推 13418 排队结算（动画播完后由 warctrl.bc1fopRst 打开结算界面）
        ctx.send(30001, build30001Packet(sim, { battleType: ADM_MONS_BATTLE_TYPE, win }));
        ctx.send(13418, {
          id,
          r2e3sult: win ? 1 : 0,
          r2e3ward: gains.map((gain) => ({ b2a3se_id: gain.id, n2u3m: gain.num })),
          r2e3play_id: i64(sim.playId),
          b2a3ttle_type: ADM_MONS_BATTLE_TYPE,
          r2e3sult1: win ? 1 : 0,
          r2o3und_end: sim.roundEnd,
          r2o3und_max: sim.roundMax,
          o2b3jects: sim.o2b3jects,
          p2_3stat: sim.p2_3stat,
          l2e3v: toInt(levels.level, 1),
          e2x3p: toInt(levels.exp, 0),
          old_l2e3v: toInt(levels.oldLevel, 1),
          old_e2x3p: toInt(levels.oldExp, 0),
        });
        if (win) {
          try {
            const info = playerInfo(ctx);
            if (info) ctx.send(11101, info);
          } catch { /* refresh push must not fail the fight */ }
          pushPlayerLevelUp(ctx, levels);
        }
      }

      if (win) {
        try {
          const taskId = toInt(row.t2a3sk_id, 0);
          recordProgressionEvent(ctx, 82, 1, taskId > 0 ? { taskId } : { skipTask: true });
        } catch {
          // Progression refresh is a side effect; the kill already succeeded.
        }
        if (typeof ctx.send === "function") {
          // sign=3 从存活组移除并加入已击杀组，同时刷新引导目标。
          ctx.send(13415, { sign: 3, list: [{ id }] });
        }
      }
      return null;
    }, {
      status: "implemented",
      path: PATH,
      note: "主城怪 13417：校验区域解锁+引导+未击杀，接入 simulateBattle 结算（引导怪 6/7 保底通关），发 g2a3in/经验、记录击杀、推进主线82/引导kill、推13418(含战报统计)/11101/13415",
    });
  },
};
