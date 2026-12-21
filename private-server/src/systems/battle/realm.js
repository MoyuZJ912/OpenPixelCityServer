// 深境试炼 / 阵营塔（r4e5alm_tower_cfg）：
//   16850 状态读、16851 挑战(写，推 16852)、16853 领取守关奖励(写)、
//   16854 刷新助战/快速通关英雄(写)、16855 快速通关(写)。
// 状态在 player.state.battle.realm；写后 savePlayer。
import {
  i8,
  i16,
  i64,
  num,
  configIndex,
  ensureRealm,
  persist,
  nextGuardId,
} from "./common.js";
import { simulateBattle, build30001Packet, normalizeMonsterBaseId } from "./engine.js";
import { grantItems } from "../ext-helpers.js";
import { recordProgressionEvent } from "../progression.js";

const PATH = "systems/battle/realm.js";
const REALM_BATTLE_TYPE = 22; // bc1eBzZdTp.RealmTow3e2r

function realmGuardInfo(config, type, guard) {
  try {
    const tbl = config && typeof config.get === "function" ? config.get("r4e5alm_tower_cfg") : null;
    const row = tbl && tbl["2"] && tbl["2"][String(type)] && tbl["2"][String(type)][String(guard)];
    if (row) {
      return {
        fc: Math.max(100, num(row.f2c, 1000)),
        monId: normalizeMonsterBaseId(config, num(row.m2o3del_id, 0)),
        name: String(row.n2a3me || `深境试炼${guard}`),
      };
    }
  } catch { /* ignore */ }
  return { fc: 1000, monId: 0, name: `深境试炼${guard}` };
}

function realmNextGuard(idx, type, current) {
  const ids = idx.realm.byType.get(type) || [];
  if (!ids.length) return 0;
  return nextGuardId(idx.realm.guards, ids, current);
}

function pushRealmSettle(ctx, type, guard, sim) {
  const idx = configIndex(ctx.config);
  const rec = idx.realm.guards.get(guard);
  const reward = rec && Array.isArray(rec.reward) ? rec.reward : [];
  if (typeof ctx.send === "function") {
    ctx.send(30001, build30001Packet(sim, { battleType: REALM_BATTLE_TYPE, win: true }));
    ctx.send(16852, {
      d2u3n_id: i16(type),
      g2u3ard: num(guard),
      r2e3sult: 1,
      r2e3ward: reward,
      l2i3st: [{
        r2e3play_id: i64(sim.playId),
        b2a3ttle_type: REALM_BATTLE_TYPE,
        r2e3sult1: 1,
        r2o3und_end: sim.roundEnd,
        r2o3und_max: sim.roundMax,
        o2b3jects: sim.o2b3jects,
        p2_3stat: sim.p2_3stat,
      }],
    });
  }
}

export default {
  register(dispatch) {
    dispatch.register(16850, (ctx) => {
      const idx = configIndex(ctx.config);
      const r = ensureRealm(ctx.player, idx);
      const types = idx.realm.types.length ? idx.realm.types : [101, 102, 103, 104];
      const list = types.map((type) => {
        const st = r.types[String(type)] || { guard: 0, reward: [] };
        return {
          d2u3n_id: i16(type),
          g2u3ard: num(st.guard),
          r2e3ward: (Array.isArray(st.reward) ? st.reward : []).map((id) => ({ g2u3ard_id: num(id) })),
        };
      });
      return {
        i2d: i16(r.type),
        l2i3st: list,
        b2a3ttle_times: i16(r.battleTimes),
        i2t3em_id: num(r.itemId),
        i2t3em_num: i16(r.itemNum),
        t2i3mes: i8(r.times),
        r2e3fresh_times: i8(r.refreshTimes),
      };
    }, { status: "implemented", path: PATH, note: "深境试炼状态读" });

    dispatch.register(16851, (ctx) => {
      const idx = configIndex(ctx.config);
      const type = num(ctx.data.d2u3n_id);
      const r = ensureRealm(ctx.player, idx);
      const ids = idx.realm.byType.get(type) || [];
      if (!ids.length) {
        return { c2o3de: 0, m2s3g: "试炼未开放", d2u3n_id: i16(type), g2u3ard: 0, b2a3ttle_times: i16(r.battleTimes) };
      }
      r.type = type;
      const st = r.types[String(type)];
      const next = realmNextGuard(idx, type, st.guard);
      // 已全部通关时允许重复挑战最后一关。
      const targetGuard = next || st.guard || ids[ids.length - 1];
      st.guard = targetGuard;
      r.battleTimes = Math.min(32767, num(r.battleTimes) + 1);
      const info = realmGuardInfo(ctx.config, type, targetGuard);
      const playId = (num(ctx.player?.id, 1) * 100067 + (num(ctx.serverNow, Math.floor(Date.now() / 1000)) % 1000003) + num(r.battleTimes, 0)) % 4294967296;
      const sim = simulateBattle({
        player: ctx.player,
        config: ctx.config,
        enemyFc: info.fc,
        monId: info.monId || undefined,
        enemyName: info.name,
        playId,
        battleType: REALM_BATTLE_TYPE,
        lineupType: type === 102 ? 37 : 36, // bc1eBzTp.RealmTow3e2r1/2
      });
      pushRealmSettle(ctx, type, targetGuard, sim);
      if (sim.win) {
        const gRow = idx.realm.guards.get(targetGuard);
        const rw = gRow && Array.isArray(gRow.reward) ? gRow.reward : [];
        if (rw.length > 0) {
          grantItems(ctx, rw.map((x) => ({ id: num(x.b2a3se_id), num: num(x.n2u3m) })).filter((x) => x.id > 0 && x.num > 0));
        }
      }
      persist(ctx);
      try {
        recordProgressionEvent(ctx, 103, 1); // main_task 507: 5-7 挑战深境试炼
      } catch { /* progression side effect must not break realm challenge */ }
      return {
        c2o3de: 1,
        m2s3g: "ok",
        d2u3n_id: i16(type),
        g2u3ard: num(st.guard),
        b2a3ttle_times: i16(r.battleTimes),
      };
    }, { status: "implemented", path: PATH, note: "挑战深境试炼，写 guard/battle_times 并推 16852" });

    dispatch.register(16853, (ctx) => {
      const idx = configIndex(ctx.config);
      const type = num(ctx.data.d2u3n_id);
      const guard = num(ctx.data.g2u3ard);
      const r = ensureRealm(ctx.player, idx);
      const st = r.types[String(type)];
      if (!st) return { c2o3de: 0, m2s3g: "试炼未开放", d2u3n_id: i16(type), g2u3ard: guard };
      const thresholds = idx.realm.thresholds.get(type) || [];
      if (!thresholds.includes(guard)) {
        return { c2o3de: 0, m2s3g: "奖励档位不存在", d2u3n_id: i16(type), g2u3ard: guard };
      }
      if (num(st.guard) < guard) {
        return { c2o3de: 0, m2s3g: "未达到奖励层数", d2u3n_id: i16(type), g2u3ard: guard };
      }
      if (st.reward.includes(guard)) {
        return { c2o3de: 0, m2s3g: "奖励已领取", d2u3n_id: i16(type), g2u3ard: guard };
      }
      st.reward.push(guard);
      persist(ctx);
      return { c2o3de: 1, m2s3g: "ok", d2u3n_id: i16(type), g2u3ard: guard };
    }, { status: "implemented", path: PATH, note: "领取深境试炼层数奖励，写 r2e3ward" });

    dispatch.register(16854, (ctx) => {
      const idx = configIndex(ctx.config);
      const r = ensureRealm(ctx.player, idx);
      if (num(r.refreshTimes) >= idx.realm.refreshMax) {
        return { c2o3de: 0, m2s3g: "刷新次数不足", i2t3em_id: num(r.itemId), i2t3em_num: i16(r.itemNum), r2e3fresh_times: i8(r.refreshTimes) };
      }
      r.refreshTimes = num(r.refreshTimes) + 1;
      const items = idx.realm.reportItems;
      if (items.length > 0) {
        const item = items[num(r.refreshTimes) % items.length];
        r.itemId = num(item.id);
        r.itemNum = num(item.num, 1);
      }
      persist(ctx);
      return {
        c2o3de: 1,
        m2s3g: "ok",
        i2t3em_id: num(r.itemId),
        i2t3em_num: i16(r.itemNum),
        r2e3fresh_times: i8(r.refreshTimes),
      };
    }, { status: "implemented", path: PATH, note: "刷新深境试炼快速通关英雄，写 refresh_times" });

    dispatch.register(16855, (ctx) => {
      const idx = configIndex(ctx.config);
      const r = ensureRealm(ctx.player, idx);
      if (num(r.times) >= idx.realm.fastTimes) {
        return { c2o3de: 0, m2s3g: "快速通关次数不足", i2t3em_id: num(r.itemId), i2t3em_num: i16(r.itemNum), t2i3mes: i8(r.times) };
      }
      r.times = num(r.times) + 1;
      const type = num(r.type);
      const st = r.types[String(type)];
      const ids = idx.realm.byType.get(type) || [];
      if (st && ids.length) {
        const next = realmNextGuard(idx, type, st.guard);
        if (next) {
          st.guard = next;
          r.battleTimes = Math.min(32767, num(r.battleTimes) + 1);
        }
      }
      persist(ctx);
      return {
        c2o3de: 1,
        m2s3g: "ok",
        i2t3em_id: num(r.itemId),
        i2t3em_num: i16(r.itemNum),
        t2i3mes: i8(r.times),
      };
    }, { status: "implemented", path: PATH, note: "快速通关，写 times 并推进当前试炼 guard" });
  },
};

