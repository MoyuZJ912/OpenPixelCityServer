// Union (cross-server alliance) protocols (unionctrl.ts): 15 protocols (22001-22013, 22015, 22016).
// Backed by u4n5ion_cfg; reads existing xkSocialDb guilds/players read-only.
import {
  toNum,
  clampInt,
  fillReply,
  nowMs,
  nowSec,
  todayKey,
  getBucket,
  savePlayer,
  grantItems,
  spendItems,
  parseGoodsStr,
  registerHandlers,
} from "../ext-helpers.js";
import {
  loadExtDb,
  saveExtDb,
  readSocialDb,
  resolvePlayerSnapshot,
  getGuildPost,
  getPlayerUnionPost,
  getUnionSeasonEndSec,
  resolveUnionForPlayer,
  addUnionLog,
} from "./shared.js";

const PATH = "systems/social-ext/union-ext.js";

export function getUnionBucket(player) {
  return getBucket(player, "socialExt", "union", () => ({
    day: "",
    donateTimes: 0,
    claimedDonateChests: [],
    claimedLevelRewards: [],
  }));
}

export function syncUnionDaily(ub, ms) {
  const day = todayKey(ms);
  if (ub.day !== day) {
    ub.day = day;
    ub.donateTimes = 0;
    ub.claimedDonateChests = [];
  }
  if (!Array.isArray(ub.claimedDonateChests)) ub.claimedDonateChests = [];
  if (!Array.isArray(ub.claimedLevelRewards)) ub.claimedLevelRewards = [];
}

export function getUnionGuilds(socialDb, union) {
  const out = [];
  for (const gid of union.guildIds || []) {
    const g = socialDb.guilds[String(toNum(gid, 0))];
    if (g && typeof g === "object") out.push(g);
  }
  return out;
}

function formatUnionMember(store, socialDb, union, guild, m, hub) {
  const pid = toNum(m?.playerId, 0);
  const snap = resolvePlayerSnapshot(store, socialDb, pid);
  const uPost = pid === toNum(union.leaderId, 0) ? 100 : (toNum(m?.post, 0) >= 80 ? 80 : (toNum(m?.post, 0) >= 60 ? 60 : 10));
  const donRec = union.memberDonates && union.memberDonates[String(pid)];
  const online = hub && typeof hub.isOnline === "function"
    ? (hub.isOnline(pid) ? 1 : 0)
    : (snap ? snap.online : 0);
  return {
    p2l3ayer_id: pid,
    p2l3ayer_name: snap ? snap.name : `玩家${pid}`,
    p2l3ayer_lev: snap ? snap.level : 1,
    p2l3ayer_fc: snap ? snap.fc : 1000,
    s2h3ow: [],
    o2f3ficer: 1,
    p2l3ayer_srv_id: 1,
    u2n3ion_post: uPost,
    g2u3ild_post: clampInt(m?.post, 0, 127),
    d2o3nate: Math.max(0, toNum(donRec?.total, 0)),
    g2u3ild_srv_id: 1,
    g2u3ild_name: guild ? String(guild.name || "") : "",
    l2a3st_logout: snap ? snap.lastLogoutSec : 0,
    s2t3atus: online,
    t2i3tle: [],
  };
}

export function formatUnionSummary(socialDb, union) {
  const guilds = getUnionGuilds(socialDb, union);
  const memberSet = new Set();
  let totalFc = 0;
  for (const g of guilds) {
    totalFc += Math.max(0, toNum(g.fc, 0));
    for (const m of g.members || []) {
      if (m && typeof m === "object") {
        const pid = toNum(m.playerId, 0);
        if (pid > 0) memberSet.add(pid);
      }
    }
  }
  return {
    u2n3ion_id: union.id,
    u2n3ion_name: union.name,
    u2n3ion_lev: clampInt(union.lev, 1, 127),
    u2n3ion_exp: Math.max(0, toNum(union.exp, 0)),
    u2n3ion_flag: clampInt(union.flag, 1, 127),
    u2n3ion_notice: union.notice,
    u2n3ion_fc: totalFc,
    u2n3ion_guild_num: clampInt(guilds.length || union.guildIds.length, 0, 127),
    u2n3ion_mem_num: clampInt(memberSet.size, 0, 32767),
    u2n3ion_leader_srv: 1,
    u2n3ion_leader_name: union.leaderName || "",
    u2n3ion_leader_officer: 1,
  };
}

function donateTierFor(ucfg, nextTimes) {
  for (const row of Object.values(ucfg.donateTiers || {})) {
    const min = toNum(row?.m2i3n, 0);
    const max = toNum(row?.m2a3x, 0);
    if (nextTimes >= min && nextTimes <= max) return row;
  }
  return null;
}

function maybeLevelUpUnion(union, ucfg) {
  let maxLev = union.lev;
  for (const row of Object.values(ucfg.levels || {})) {
    const lv = toNum(row?.l2e3v, 0);
    const expReq = toNum(row?.e2x3p, 0);
    if (lv > maxLev && toNum(union.exp, 0) >= expReq) {
      maxLev = lv;
    }
  }
  union.lev = maxLev;
}

function hasUnionAuth(union, guild, ucfg, playerId, action) {
  const post = getPlayerUnionPost(union, guild, playerId);
  const need = toNum(ucfg?.auth?.[action], 100);
  return post >= need;
}

export function registerUnionExt(dispatch, deps) {
  const { protocol } = deps;
  const defs = [
    {
      id: 22001,
      status: "implemented",
      path: PATH,
      note: "本联盟成员列表（聚合联盟下属公会成员）",
      fn: (ctx) => {
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union, guild } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22001, { l2i3st: [] });
        saveExtDb(ctx.store, acc);
        const list = [];
        const seen = new Set();
        const guilds = getUnionGuilds(socialDb, union);
        if (guilds.length === 0 && guild) guilds.push(guild);
        for (const g of guilds) {
          for (const m of g.members || []) {
            if (!m || typeof m !== "object") continue;
            const pid = toNum(m.playerId, 0);
            if (!pid || seen.has(pid)) continue;
            seen.add(pid);
            list.push(formatUnionMember(ctx.store, socialDb, union, g, m, ctx.hub));
          }
        }
        return fillReply(protocol, 22001, { l2i3st: list });
      },
    },
    {
      id: 22002,
      status: "implemented",
      path: PATH,
      note: "全服联盟列表",
      fn: (ctx) => {
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        resolveUnionForPlayer(ctx, db, socialDb);
        saveExtDb(ctx.store, acc);
        const list = Object.values(db.unions)
          .filter((u) => u && typeof u === "object")
          .sort((a, b) => toNum(b.lev, 1) - toNum(a.lev, 1) || toNum(b.exp, 0) - toNum(a.exp, 0))
          .map((u) => formatUnionSummary(socialDb, u));
        return fillReply(protocol, 22002, { l2i3st: list });
      },
    },
    {
      id: 22003,
      status: "implemented",
      path: PATH,
      note: "查询指定联盟下属公会列表",
      fn: (ctx) => {
        const unionId = toNum(ctx.data?.u2n3ion_id, 0);
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const resolved = resolveUnionForPlayer(ctx, db, socialDb);
        saveExtDb(ctx.store, acc);
        const union = (unionId && db.unions[String(unionId)]) || resolved.union;
        if (!union) return fillReply(protocol, 22003, { u2n3ion_id: unionId, l2i3st: [] });
        const list = getUnionGuilds(socialDb, union).map((g) => ({
          g2u3ild_id: g.id,
          g2u3ild_name: String(g.name || ""),
          g2u3ild_lev: clampInt(g.level, 1, 127),
          g2u3ild_flag: clampInt(g.flagId, 0, 127),
          g2u3ild_fc: Math.max(0, toNum(g.fc, 0)),
          g2u3ild_srv_id: 1,
          g2u3ild_donate: Math.max(0, toNum(g.donations, 0)),
          g2u3ild_mem_num: Array.isArray(g.members) ? g.members.length : 0,
        }));
        return fillReply(protocol, 22003, { u2n3ion_id: union.id, l2i3st: list });
      },
    },
    {
      id: 22004,
      status: "implemented",
      path: PATH,
      note: "查询联盟内指定公会的成员列表",
      fn: (ctx) => {
        const unionId = toNum(ctx.data?.u2n3ion_id, 0);
        const guildId = toNum(ctx.data?.g2u3ild_id, 0);
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const resolved = resolveUnionForPlayer(ctx, db, socialDb);
        saveExtDb(ctx.store, acc);
        const union = (unionId && db.unions[String(unionId)]) || resolved.union;
        const guild = guildId ? socialDb.guilds[String(guildId)] : null;
        if (!union || !guild) {
          return fillReply(protocol, 22004, { u2n3ion_id: unionId, g2u3ild_id: guildId, l2i3st: [] });
        }
        const list = (guild.members || [])
          .filter((m) => m && typeof m === "object" && toNum(m.playerId, 0) > 0)
          .map((m) => formatUnionMember(ctx.store, socialDb, union, guild, m, ctx.hub));
        return fillReply(protocol, 22004, { u2n3ion_id: union.id, g2u3ild_id: guild.id, l2i3st: list });
      },
    },
    {
      id: 22005,
      status: "implemented",
      path: PATH,
      note: "修改联盟名称（校验 u4n5ion_cfg[3] rename 权限与 rename_cost）",
      fn: (ctx) => {
        const name = String(ctx.data?.u2n3ion_name ?? "").trim();
        if (!name) return fillReply(protocol, 22005, { r2e3s: 0, m2s3g: "联盟名称不能为空" });
        if ([...name].length > 16) return fillReply(protocol, 22005, { r2e3s: 0, m2s3g: "联盟名称过长" });
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union, guild, ucfg } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22005, { r2e3s: 0, m2s3g: "尚未加入联盟" });
        if (!hasUnionAuth(union, guild, ucfg, ctx.player.id, "rename")) {
          return fillReply(protocol, 22005, { r2e3s: 0, m2s3g: "没有修改权限" });
        }
        if (toNum(union.renameCount, 0) > 0 && !spendItems(ctx, ucfg.renameCost)) {
          return fillReply(protocol, 22005, { r2e3s: 0, m2s3g: "钻石不足" });
        }
        const oldName = union.name;
        union.name = name;
        union.renameCount = toNum(union.renameCount, 0) + 1;
        addUnionLog(union, nowSec(ctx), 1, ctx.player.name || `玩家${ctx.player.id}`, `${oldName}->${name}`);
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 22005, {
          r2e3s: 1,
          m2s3g: "ok",
          u2n3ion_name: union.name,
          u2n3ion_count: clampInt(union.renameCount, 0, 127),
        });
      },
    },
    {
      id: 22006,
      status: "implemented",
      path: PATH,
      note: "修改联盟旗帜（校验 u4n5ion_cfg[3] flag 权限、flag_ids 与 flag_cost）",
      fn: (ctx) => {
        const flag = toNum(ctx.data?.u2n3ion_flag, 0);
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union, guild, ucfg } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22006, { r2e3s: 0, m2s3g: "尚未加入联盟" });
        if (!hasUnionAuth(union, guild, ucfg, ctx.player.id, "flag")) {
          return fillReply(protocol, 22006, { r2e3s: 0, m2s3g: "没有修改权限" });
        }
        if (!ucfg.flagIds.includes(flag)) {
          return fillReply(protocol, 22006, { r2e3s: 0, m2s3g: "无效旗帜编号" });
        }
        if (flag !== union.flag && !spendItems(ctx, ucfg.flagCost)) {
          return fillReply(protocol, 22006, { r2e3s: 0, m2s3g: "钻石不足" });
        }
        union.flag = flag;
        addUnionLog(union, nowSec(ctx), 2, ctx.player.name || `玩家${ctx.player.id}`, String(flag));
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 22006, { r2e3s: 1, m2s3g: "ok", u2n3ion_flag: flag });
      },
    },
    {
      id: 22007,
      status: "implemented",
      path: PATH,
      note: "修改联盟公告（校验 u4n5ion_cfg[3] notice 权限）",
      fn: (ctx) => {
        const notice = String(ctx.data?.u2n3ion_notice ?? "").trim();
        if ([...notice].length > 200) return fillReply(protocol, 22007, { r2e3s: 0, m2s3g: "公告过长" });
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union, guild, ucfg } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22007, { r2e3s: 0, m2s3g: "尚未加入联盟" });
        if (!hasUnionAuth(union, guild, ucfg, ctx.player.id, "notice")) {
          return fillReply(protocol, 22007, { r2e3s: 0, m2s3g: "没有修改权限" });
        }
        union.notice = notice;
        addUnionLog(union, nowSec(ctx), 3, ctx.player.name || `玩家${ctx.player.id}`, "更新公告");
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 22007, { r2e3s: 1, m2s3g: "ok", u2n3ion_notice: notice });
      },
    },
    {
      id: 22008,
      status: "implemented",
      path: PATH,
      note: "发送联盟群发邮件（校验 u4n5ion_cfg[3] mail 权限、每日上限与免费次数）",
      fn: (ctx) => {
        const title = String(ctx.data?.t2i3tle ?? "").trim();
        const content = String(ctx.data?.c2o3ntent ?? "").trim();
        if (!title || !content) return fillReply(protocol, 22008, { r2e3s: 0, m2s3g: "标题或内容不能为空" });
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union, guild, ucfg } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22008, { r2e3s: 0, m2s3g: "尚未加入联盟" });
        if (!hasUnionAuth(union, guild, ucfg, ctx.player.id, "mail")) {
          return fillReply(protocol, 22008, { r2e3s: 0, m2s3g: "没有发送权限" });
        }
        if (union.mailCount >= ucfg.mailLimit) {
          return fillReply(protocol, 22008, { r2e3s: 0, m2s3g: "今日联盟邮件已达上限" });
        }
        if (union.mailCount >= ucfg.mailFree && !spendItems(ctx, ucfg.mailCost)) {
          return fillReply(protocol, 22008, { r2e3s: 0, m2s3g: "钻石不足" });
        }
        union.mailCount += 1;
        union.mails.unshift({
          fromId: toNum(ctx.player.id, 0),
          fromName: ctx.player.name || `玩家${ctx.player.id}`,
          title: title.slice(0, 60),
          content: content.slice(0, 400),
          time: nowSec(ctx),
        });
        if (union.mails.length > 50) union.mails.length = 50;
        addUnionLog(union, nowSec(ctx), 4, ctx.player.name || `玩家${ctx.player.id}`, title.slice(0, 30));
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 22008, {
          r2e3s: 1,
          m2s3g: "ok",
          u2n3ion_mail_count: clampInt(union.mailCount, 0, 127),
        });
      },
    },
    {
      id: 22009,
      status: "implemented",
      path: PATH,
      note: "联盟捐献（按 u4n5ion_cfg[6] 阶梯消耗并发放奖励、提升联盟经验）",
      fn: (ctx) => {
        const rawTimes = toNum(ctx.data?.t2i3mes, 0);
        if (rawTimes <= 0) return fillReply(protocol, 22009, { r2e3s: 0, m2s3g: "捐献次数无效" });
        const timesReq = clampInt(rawTimes, 1, 20);
        const ms = nowMs(ctx);
        const sec = nowSec(ctx);
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union, ucfg } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22009, { r2e3s: 0, m2s3g: "尚未加入联盟" });
        const ub = getUnionBucket(ctx.player);
        syncUnionDaily(ub, ms);
        const costTotal = [];
        const gainTotal = [];
        for (let i = 1; i <= timesReq; i++) {
          const tier = donateTierFor(ucfg, ub.donateTimes + i);
          if (!tier) return fillReply(protocol, 22009, { r2e3s: 0, m2s3g: "今日捐献次数已达上限" });
          costTotal.push(...parseGoodsStr(String(tier.l2o3ss || "")));
          gainTotal.push(...parseGoodsStr(String(tier.g2a3in || "")));
        }
        if (costTotal.length > 0 && !spendItems(ctx, costTotal)) {
          return fillReply(protocol, 22009, { r2e3s: 0, m2s3g: "钻石不足" });
        }
        if (gainTotal.length > 0) grantItems(ctx, gainTotal);
        ub.donateTimes += timesReq;
        union.exp = toNum(union.exp, 0) + timesReq * ucfg.donateUnionExp;
        union.donate = toNum(union.donate, 0) + timesReq * ucfg.contributeDonate;
        maybeLevelUpUnion(union, ucfg);
        const pid = toNum(ctx.player.id, 0);
        const pk = String(pid);
        const prev = union.memberDonates[pk] && typeof union.memberDonates[pk] === "object"
          ? union.memberDonates[pk]
          : { total: 0, times: 0, sec: 0 };
        union.memberDonates[pk] = {
          playerId: pid,
          name: ctx.player.name || `玩家${pid}`,
          level: clampInt(ctx.player.level, 1, 65535),
          total: toNum(prev.total, 0) + timesReq * ucfg.contributeDonate,
          times: toNum(prev.times, 0) + timesReq,
          sec,
        };
        addUnionLog(union, sec, 5, ctx.player.name || `玩家${pid}`, String(timesReq));
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 22009, {
          r2e3s: 1,
          m2s3g: "ok",
          u2n3ion_donate: union.donate,
          t2i3mes: ub.donateTimes,
        });
      },
    },
    {
      id: 22010,
      status: "implemented",
      path: PATH,
      note: "领取联盟捐献进度宝箱",
      fn: (ctx) => {
        const chestNum = toNum(ctx.data?.n2u3m, 0);
        const ms = nowMs(ctx);
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union, ucfg } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22010, { r2e3s: 0, m2s3g: "尚未加入联盟" });
        const chest = ucfg.donateChests[String(chestNum)];
        if (!chest) return fillReply(protocol, 22010, { r2e3s: 0, m2s3g: "宝箱档位无效" });
        const ub = getUnionBucket(ctx.player);
        syncUnionDaily(ub, ms);
        if (ub.claimedDonateChests.includes(chestNum)) {
          return fillReply(protocol, 22010, { r2e3s: 0, m2s3g: "宝箱奖励已领取" });
        }
        if (toNum(union.donate, 0) < toNum(chest.c2o3unt, chestNum)) {
          return fillReply(protocol, 22010, { r2e3s: 0, m2s3g: "捐献进度不足" });
        }
        ub.claimedDonateChests.push(chestNum);
        const reward = parseGoodsStr(String(chest.a2w3ard || ""));
        if (reward.length > 0) grantItems(ctx, reward);
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 22010, { r2e3s: 1, m2s3g: "ok", n2u3m: chestNum });
      },
    },
    {
      id: 22011,
      status: "implemented",
      path: PATH,
      note: "领取联盟等级奖励",
      fn: (ctx) => {
        const targetLev = toNum(ctx.data?.u2n3ion_lev, 0);
        const ms = nowMs(ctx);
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union, ucfg } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22011, { r2e3s: 0, m2s3g: "尚未加入联盟" });
        const row = ucfg.levels[String(targetLev)];
        if (!row) return fillReply(protocol, 22011, { r2e3s: 0, m2s3g: "等级奖励不存在" });
        if (toNum(union.lev, 1) < targetLev) {
          return fillReply(protocol, 22011, { r2e3s: 0, m2s3g: "联盟等级不足" });
        }
        const ub = getUnionBucket(ctx.player);
        syncUnionDaily(ub, ms);
        if (ub.claimedLevelRewards.includes(targetLev)) {
          return fillReply(protocol, 22011, { r2e3s: 0, m2s3g: "等级奖励已领取" });
        }
        ub.claimedLevelRewards.push(targetLev);
        const reward = parseGoodsStr(String(row.a2w3ard || ""));
        if (reward.length > 0) grantItems(ctx, reward);
        savePlayer(ctx);
        saveExtDb(ctx.store, acc);
        return fillReply(protocol, 22011, { r2e3s: 1, m2s3g: "ok", u2n3ion_lev: targetLev });
      },
    },
    {
      id: 22012,
      status: "implemented",
      path: PATH,
      note: "查询联盟日志",
      fn: (ctx) => {
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22012, { l2i3st: [] });
        const list = (union.logs || []).slice(0, 50).map((b) => ({
          l2o3g_time: b.time,
          l2o3g_list: (b.list || []).map((e) => ({
            t2y3pe: e.type,
            l2o3g_name: e.name,
            l2o3g_name2: e.name2,
          })),
        }));
        return fillReply(protocol, 22012, { l2i3st: list });
      },
    },
    {
      id: 22013,
      status: "implemented",
      path: PATH,
      note: "查询联盟捐献进度与捐献记录",
      fn: (ctx) => {
        const ms = nowMs(ctx);
        const { db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const { union } = resolveUnionForPlayer(ctx, db, socialDb);
        if (!union) return fillReply(protocol, 22013, { u2n3ion_donate: 0, d2o3nate_times: 0, d2o3nate_reward: [], l2o3g: [] });
        const ub = getUnionBucket(ctx.player);
        syncUnionDaily(ub, ms);
        const logs = Object.values(union.memberDonates)
          .filter((d) => d && typeof d === "object" && toNum(d.playerId, 0) > 0)
          .sort((a, b) => toNum(b.sec, 0) - toNum(a.sec, 0))
          .slice(0, 50)
          .map((d) => {
            const snap = resolvePlayerSnapshot(ctx.store, socialDb, d.playerId);
            return {
              p2l3ayer_id: toNum(d.playerId, 0),
              p2l3ayer_name: snap ? snap.name : String(d.name || `玩家${d.playerId}`),
              l2e3v: snap ? snap.level : clampInt(d.level, 1, 65535),
              s2h3ow: [],
              o2f3ficer: 1,
              t2i3mes: toNum(d.times, 0),
              s2e3c: toNum(d.sec, 0),
            };
          });
        return fillReply(protocol, 22013, {
          u2n3ion_donate: union.donate,
          d2o3nate_times: ub.donateTimes,
          d2o3nate_reward: ub.claimedDonateChests.map((n) => ({ n2u3m: n })),
          l2o3g: logs,
        });
      },
    },
    {
      id: 22015,
      status: "implemented",
      path: PATH,
      note: "查询指定联盟详情",
      fn: (ctx) => {
        const unionId = toNum(ctx.data?.u2n3ion_id, 0);
        const { acc, db } = loadExtDb(ctx.store);
        const socialDb = readSocialDb(ctx.store);
        const resolved = resolveUnionForPlayer(ctx, db, socialDb);
        saveExtDb(ctx.store, acc);
        const union = (unionId && db.unions[String(unionId)]) || resolved.union;
        if (!union) return fillReply(protocol, 22015, { u2n3ion_id: unionId });
        return fillReply(protocol, 22015, formatUnionSummary(socialDb, union));
      },
    },
    {
      id: 22016,
      status: "implemented",
      path: PATH,
      note: "联盟赛季状态与倒计时（按 u4n5ion_cfg[1].u2n3ion_day 确定性周期计算）",
      fn: (ctx) => fillReply(protocol, 22016, { t2y3pe: 1, e2n3d_sec: getUnionSeasonEndSec(ctx.config, nowSec(ctx)) }),
    },
  ];

  return registerHandlers(dispatch, protocol, defs, PATH);
}
