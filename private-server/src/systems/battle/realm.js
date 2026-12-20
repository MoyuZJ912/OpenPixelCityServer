// 深境试炼 / 阵营塔（r4e5alm_tower_cfg）：
//   16850 状态读、16851 挑战(写，推 16852)、16853 领取守关奖励(写)、
//   16854 刷新助战/快速通关英雄(写)、16855 快速通关(写)。
// 状态在 player.state.battle.realm；写后 savePlayer。
import {
  i8,
  i16,
  num,
  configIndex,
  ensureRealm,
  persist,
  nextGuardId,
} from "./common.js";

const PATH = "systems/battle/realm.js";

function realmNextGuard(idx, type, current) {
  const ids = idx.realm.byType.get(type) || [];
  if (!ids.length) return 0;
  return nextGuardId(idx.realm.guards, ids, current);
}

function pushRealmSettle(ctx, type, guard) {
  const idx = configIndex(ctx.config);
  const rec = idx.realm.guards.get(guard);
  const reward = rec && Array.isArray(rec.reward) ? rec.reward : [];
  ctx.send(16852, {
    d2u3n_id: i16(type),
    g2u3ard: num(guard),
    r2e3sult: 1,
    r2e3ward: reward,
    l2i3st: [],
  });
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
      st.guard = next || st.guard || ids[ids.length - 1];
      r.battleTimes = Math.min(32767, num(r.battleTimes) + 1);
      pushRealmSettle(ctx, type, st.guard);
      persist(ctx);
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

