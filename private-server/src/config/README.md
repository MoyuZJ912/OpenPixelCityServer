# 配置加载器（private-server/src/config）

实现文件：`src/config/index.js`（ESM，Node 24，无额外依赖）。

```js
import { loadConfigs } from "./config/index.js";
const config = await loadConfigs(projectRoot); // projectRoot = 指尖像素城目录
```

## API

| 方法 | 说明 |
|---|---|
| `get(name)` | 返回解析后的 JSON 对象/数组；不存在返回 `undefined`。接受带或不带 `.bin`。 |
| `names()` | 返回 197 个去掉 `.bin` 的表名（排序后的新数组）。 |
| `has(name)` | 是否存在；同样接受带/不带 `.bin`。 |
| `all()` | 返回 **`Map<表名, 解析后的 JSON>` 的副本**（不是普通对象）；改动返回的 Map 不影响加载器内部状态。 |
| `source(name)` | 该表实际来源：`"server_root"` 或 `"bcpzdir"`；不存在为 `undefined`。 |
| `differences()` | `UPDATED_TABLES` 中解密后 JSON 与 bcpzdir 旧副本确实不同的表名（当前为全部 7 个）。 |

加载器另外导出：`decryptConfig(buffer)`（返回 JSON 的 UTF-8 字节，已截掉填充字节）、`parseConfig(buffer)`（解密 + JSON.parse）、`indexBcpzdirConfigs(projectRoot)`（旧副本表名→路径的 Map）、`decodeCocosUuid()`、`normalizeConfigName()`、`UPDATED_TABLES`，供测试与诊断复用。

## 解密算法（CCByte.getUTF8OfKey(4648)）

- `4648 & 0xff = 40`，`(4648 >> 8) & 0xff = 18`。
- 文件前 4 字节是小端长度 `len`，**每个字节先 ^40**。
- 从第 4 字节开始的正文，每个字节与 `[40, 18]` 循环 XOR（从下标 0 起，即偶数字节 ^40、奇数字节 ^18）。
- 取解密后正文的前 `len` 字节按 UTF-8 解码，再 `JSON.parse`；明文顶层均为 JSON object（197/197），接口允许数组。
- 实际 197 个文件都有 1 个尾部填充：正文长度为 `len + 1`，多出的那个密文字节固定为 `0x00`（解密后是 `18` 或 `40`），不属于 JSON。加载器按 `len` 截断，测试已验证重新加密可逐字节还原原文件。

验证样例：`c4h5arge_cfg` 文件 1,994,158 字节，长度头解密为 1,994,153，正文 1,994,154 字节；解密后 `{"1": {"100001": …}}`，`JSON.parse` 成功。

## 来源、名单与补齐策略

- **server_root 优先**：读取 `projectRoot/server_root/config/*.bin`，197 个全部成功，当前 197 个 `source()` 全部为 `server_root`。
- **名单**：以 server_root 目录内 `.bin` 文件名为准（197 个）；若 `projectRoot/_meta/server-root-plan.json` 存在，再并入其中 `kind: "config"` 的名单用于补缺。该名单与交接文档记录的 `bc1cngamecfg`（195 个唯一名）+ `bc1cnbegincfg`（l4a5nguage_cfg、s4e5rver_cfg）一致，测试已与 `_meta/server-root-plan.json` 的 197 个名字做集合核对。
- **bcpzdir 旧副本**：`remote/bcpzdir/config.00a64.json` 的 `paths`/`uuids`/`versions.native` 映射到 `native/xx/<uuid>.<hash>.bin`（UUID 为 Cocos 22 字符压缩格式，需 `decodeCocosUuid` 还原）。共索引到 205 个旧副本。
- **兜底**：某个规范表名在 server_root 缺失或解密/解析失败时，自动读取 bcpzdir 旧副本，`source()` 返回 `"bcpzdir"`；两者都失败时 `loadConfigs` 抛出聚合错误。当前数据没有触发兜底。
- 旧副本多出的 8 个（不在 197 名单中，不作为运行时表）：`y4y5_token_cfg`、`y4y5_upgrade_gift_cfg`、`bcsgproto`、`y4y5_direct_gift_cfg`、`a4s5sets_cfg`、`y4y5_seven_day_cfg`、`u4n5ion_dungeon_cfg`、`y4y5_new_server_gift_cfg`。

## 7 个服务器端更新表（与 bcpzdir 旧副本对比）

逐字节对比 197 个共有表：**190 个相同、7 个不同**；对这 7 个解密后做 JSON 深比较，结果也全部不同（不是仅密文或空白差异）。

| 表 | 当前来源 | server_root 字节 | bcpzdir 字节 | 顶层条目数（新 → 旧） | JSON 深比较 |
|---|---|---:|---:|---:|---|
| `c4h5arge_cfg` | server_root | 1994158 | 1727699 | 4603 → 3988 | 不同 |
| `g4i5ft_cfg` | server_root | 701379 | 701299 | 8891 → 8890 | 不同 |
| `a4c5tivity_gift_cfg` | server_root | 1255352 | 880977 | 2341 → 1641 | 不同 |
| `g4e5ar_cfg` | server_root | 1774826 | 1774825 | 14108 → 14108 | 不同 |
| `yy_gold_stone_cfg` | server_root | 1243702 | 399578 | 8712 → 2800 | 不同 |
| `yy_wish_recruit_cfg` | server_root | 100056 | 44679 | 1400 → 630 | 不同 |
| `yy_hero_token_new_cfg` | server_root | 34768 | 22368 | 281 → 181 | 不同 |

## 表结构摘要（197 张）

- 顶层类型：197 个全部为 JSON **object**，没有顶层数组；顶层值也全部是对象（无标量/数组）。
- “顶层键数”= 对象第一层键的数量。
- “条目数”= 顶层每个值（对象/数组）的直接子条目数之和。例如 map 表 `{"1":{…},"2":{…}}` 会累加两个分组的子键数。
- “顶层键预览”最多列前 8 个键，`…` 表示还有更多。
- 表格按表名排序；全量条目数合计 167,828。

| 表名 | 顶层类型 | 顶层键数 | 条目数 | 顶层键预览 |
|---|---|---:|---:|---|
| `a4c5hieve_cfg` | object | 3 | 332 | `1, 2, 3` |
| `a4c5tivity_btn_cfg` | object | 1 | 127 | `i2n3fo` |
| `a4c5tivity_gift_cfg` | object | 3 | 2341 | `1, 2, 3` |
| `a4r5ena_cfg` | object | 5 | 88 | `1, 2, 3, 5, 6` |
| `a4r5ena_door_cfg` | object | 14 | 1920 | `1, 2, 4, 5, 7, 8, 9, 10, …` |
| `a4r5ena_guard_cfg` | object | 5 | 96 | `1, 2, 3, 4, 5` |
| `a4s5sist_cfg` | object | 2 | 15 | `1, 2` |
| `acc_rebate_cfg` | object | 2 | 18 | `1, 2` |
| `archiai_cfg` | object | 2 | 104 | `1, 2` |
| `architecture2_cfg` | object | 11 | 542 | `1, 2, 3, 4, 5, 6, 7, 8, …` |
| `architecture_cfg` | object | 9 | 943 | `1, 2, 3, 5, 6, 7, 8, 9, …` |
| `b4a5tskip_cfg` | object | 3 | 11 | `1, 2, 3` |
| `b4a5ttle_buff_cfg` | object | 2 | 1351 | `1, 2` |
| `b4a5ttle_skill_cfg` | object | 6 | 1550 | `1, 3, 4, 5, 6, 7` |
| `b4e5ast_cfg` | object | 10 | 209 | `1, 2, 3, 4, 5, 6, 7, 8, …` |
| `b4e5ast_lottery_cfg` | object | 4 | 253 | `2, 3, 4, 5` |
| `b4i5rd_cfg` | object | 1 | 7 | `1` |
| `barrier_cfg` | object | 8 | 2073 | `1, 2, 3, 4, 5, 6, 7, 8` |
| `beast_forest_cfg` | object | 3 | 10 | `1, 2, 3` |
| `beast_seal_cfg` | object | 5 | 447 | `1, 2, 3, 4, 6` |
| `c4h5arge_cfg` | object | 5 | 4603 | `1, 2, 3, 4, 5` |
| `c4o5llection_cfg` | object | 6 | 138 | `1, 2, 3, 4, 5, 6` |
| `c4o5lor_cfg` | object | 1 | 23 | `c2o3lor_mapping` |
| `c4o5mb_cfg` | object | 3 | 235 | `1, 2, 3` |
| `crush_game_cfg` | object | 5 | 29 | `1, 2, 3, 4, 5` |
| `d4a5ily_dungeon_cfg` | object | 6 | 15472 | `1, 2, 3, 5, 6, 7` |
| `d4r5agon_soul_cfg` | object | 5 | 436 | `1, 2, 3, 4, 5` |
| `demon_scroll_cfg` | object | 21 | 1395 | `1, 3, 4, 5, 6, 10, 11, 12, …` |
| `e4f5fect_cfg` | object | 2 | 1744 | `1, 2` |
| `e4s5cort_cfg` | object | 4 | 56 | `1, 2, 4, 5` |
| `e4x5p_cfg` | object | 2 | 309 | `1, 2` |
| `endless_realm_cfg` | object | 8 | 300 | `1, 2, 3, 5, 7, 9, 12, 15` |
| `exchange_item_cfg` | object | 1 | 11 | `2` |
| `f4a5shion_shop_cfg` | object | 1 | 9 | `2` |
| `f4r5iend_cfg` | object | 3 | 14 | `1, 2, 3` |
| `feitian_victory_cfg` | object | 5 | 98 | `1, 3, 5, 6, 7` |
| `forever_card_cfg` | object | 2 | 5 | `1, 2` |
| `g4e5ar_cfg` | object | 12 | 14108 | `1, 2, 3, 4, 5, 6, 7, 8, …` |
| `g4e5ar_dice_cfg` | object | 4 | 66 | `1, 2, 5, 6` |
| `g4e5ar_pub_cfg` | object | 3 | 57 | `3, 4, 5` |
| `g4i5ft_cfg` | object | 1 | 8891 | `g2i3ftInfo` |
| `g4o5d_dungeon_cfg` | object | 6 | 89 | `1, 2, 3, 4, 5, 7` |
| `g4o5d_hall_cfg` | object | 4 | 77 | `1, 2, 3, 4` |
| `g4u5ard_cfg` | object | 3 | 24 | `1, 2, 3` |
| `g4u5ard_jz_cfg` | object | 5 | 3261 | `1, 2, 3, 5, 6` |
| `g4u5ide_cfg` | object | 8 | 646 | `1, 2, 3, 4, 5, 6, 7, 8` |
| `g4u5ild_arena_cfg` | object | 2 | 25 | `1, 2` |
| `g4u5ild_boss_cfg` | object | 6 | 1159 | `1, 3, 4, 5, 6, 8` |
| `g4u5ild_boss_new_cfg` | object | 4 | 947 | `1, 2, 4, 5` |
| `g4u5ild_build_cfg` | object | 5 | 27 | `1, 2, 3, 4, 5` |
| `g4u5ild_cfg` | object | 6 | 91 | `1, 2, 3, 4, 5, 7` |
| `g4u5ild_dungeon_cfg` | object | 5 | 332 | `1, 2, 3, 4, 5` |
| `g4u5ild_kj_cfg` | object | 6 | 1877 | `1, 2, 3, 4, 5, 6` |
| `g4u5ild_medal_cfg` | object | 3 | 84 | `2, 3, 4` |
| `g4u5ild_race_cfg` | object | 4 | 69 | `1, 2, 3, 6` |
| `g4u5ild_sacrifice_cfg` | object | 2 | 8 | `1, 2` |
| `gear_stone_cfg` | object | 6 | 144 | `1, 2, 3, 6, 7, 10` |
| `gh_charge_cfg` | object | 3 | 16 | `1, 2, 3` |
| `guild_bargain_cfg` | object | 2 | 181 | `1, 2` |
| `guild_hero_aid_cfg` | object | 4 | 17 | `1, 2, 3, 4` |
| `guild_war_cfg` | object | 7 | 65 | `1, 2, 3, 4, 5, 6, 7` |
| `h4a5ng_up_cfg` | object | 5 | 80 | `1, 2, 3, 5, 6` |
| `h4e5lp_cfg` | object | 1 | 331 | `1` |
| `h4e5nshin_cfg` | object | 6 | 463 | `1, 2, 3, 4, 5, 6` |
| `h4e5nshin_lottery_cfg` | object | 2 | 23 | `1, 2` |
| `h4e5ro_ability_cfg` | object | 3 | 415 | `1, 2, 3` |
| `h4e5ro_cfg` | object | 19 | 7798 | `1, 2, 3, 4, 5, 6, 7, 8, …` |
| `h4e5ro_emaki_cfg` | object | 5 | 331 | `1, 2, 3, 4, 5` |
| `h4e5ro_equip_cfg` | object | 11 | 14966 | `1, 2, 3, 4, 5, 7, 8, 9, …` |
| `h4e5ro_fashion_cfg` | object | 2 | 116 | `1, 2` |
| `h4e5ro_jiangxing_cfg` | object | 7 | 559 | `1, 2, 3, 4, 7, 8, 9` |
| `h4e5ro_link_cfg` | object | 2 | 572 | `1, 2` |
| `h4e5ro_passive_cfg` | object | 2 | 2628 | `1, 2` |
| `h4e5ro_star_lottery_cfg` | object | 4 | 283 | `1, 2, 3, 4` |
| `h4e5ro_yinghun_cfg` | object | 4 | 525 | `1, 2, 3, 4` |
| `h4i5ll_top_cfg` | object | 8 | 65 | `1, 2, 3, 5, 6, 7, 8, 10` |
| `hero_sl_skill_cfg` | object | 3 | 210 | `2, 3, 4` |
| `holy_goods_lottery_cfg` | object | 3 | 43 | `1, 2, 4` |
| `holy_land_cfg` | object | 4 | 214 | `1, 2, 3, 4` |
| `holy_land_shop_cfg` | object | 1 | 162 | `2` |
| `holy_land_token_cfg` | object | 3 | 8 | `1, 3, 4` |
| `i4t5em_cfg` | object | 3 | 5854 | `2, 3, g2o3odsData` |
| `j4a5de_cfg` | object | 3 | 116 | `1, 2, 3` |
| `k4i5ng_war_cfg` | object | 4 | 50 | `1, 2, 3, 5` |
| `l4a5nguage_cfg` | object | 1 | 8668 | `1` |
| `l4i5nk_cfg` | object | 2 | 378 | `1, 2` |
| `l4o5ver_cfg` | object | 8 | 54 | `1, 2, 3, 4, 5, 6, 7, 8` |
| `l4o5ver_play_cfg` | object | 7 | 85 | `1, 2, 3, 5, 6, 7, 8` |
| `likes_cfg` | object | 1 | 8 | `2` |
| `m4a5il_cfg` | object | 1 | 316 | `1` |
| `m4a5in_guard_cfg` | object | 13 | 2060 | `1, 2, 3, 4, 5, 6, 7, 8, …` |
| `m4a5ze_cfg` | object | 6 | 1338 | `1, 3, 4, 7, 8, 12` |
| `m4i5ni_game_cfg` | object | 5 | 310 | `1, 2, 3, 4, 5` |
| `m4o5del_cfg` | object | 3 | 326 | `1, 2, 3` |
| `m4o5nth_card_cfg` | object | 1 | 2 | `1` |
| `main_event_cfg` | object | 4 | 89 | `2, 5, 6, 7` |
| `main_task_cfg` | object | 1 | 518 | `2` |
| `o4f5ficer_cfg` | object | 4 | 568 | `1, 2, 3, 4` |
| `o4n5ce_gift_cfg` | object | 1 | 4 | `1` |
| `o4p5en_cfg` | object | 2 | 305 | `1, 2` |
| `p4e5ak_race_cfg` | object | 2 | 11 | `1, 2` |
| `p4o5ster_cfg` | object | 1 | 46 | `1` |
| `p4r5ivilege_cfg` | object | 3 | 12 | `2, 3, 4` |
| `p4u5b_cfg` | object | 4 | 79 | `1, 2, 3, 5` |
| `painting_cfg` | object | 1 | 43 | `1` |
| `prosperity_cfg` | object | 1 | 51 | `2` |
| `r4a5nk_cfg` | object | 4 | 378 | `1, 2, 3, 5` |
| `r4e5alm_arena_cfg` | object | 4 | 51 | `1, 2, 5, 6` |
| `r4e5alm_tower_cfg` | object | 4 | 74 | `1, 2, 3, 6` |
| `r4e5c_camp_cfg` | object | 3 | 72 | `1, 2, 3` |
| `raid_cfg` | object | 6 | 770 | `1, 2, 3, 6, 10, 11` |
| `s4e5rver_cfg` | object | 6 | 177 | `1, 2, 3, 4, 5, 6` |
| `s4h5are_cfg` | object | 10 | 75 | `1, 2, 3, 4, 5, 7, 8, 9, …` |
| `s4h5op_cfg` | object | 4 | 628 | `1, 2, 3, 4` |
| `s4h5ow_cfg` | object | 6 | 344 | `1, 2, 3, 4, 5, 6` |
| `s4i5gn_cfg` | object | 3 | 14 | `2, 3, 4` |
| `s4i5ngle_rider_cfg` | object | 3 | 17 | `1, 2, 3` |
| `s4t5age_race_cfg` | object | 4 | 101 | `1, 4, 5, 6` |
| `s4w5ord_cfg` | object | 12 | 2418 | `1, 2, 3, 4, 5, 6, 7, 9, …` |
| `secret_area_cfg` | object | 14 | 1200 | `1, 3, 4, 5, 6, 10, 11, 12, …` |
| `sl_attr_cfg` | object | 1 | 38 | `1` |
| `slg_cfg` | object | 9 | 162 | `1, 2, 4, 5, 6, 7, 8, 9, …` |
| `sworn_team_cfg` | object | 4 | 325 | `1, 2, 3, 4` |
| `sys_eff` | object | 2 | 59 | `1, 2` |
| `t4a5lk_cfg` | object | 2 | 21 | `1, 5` |
| `t4a5sk_cfg` | object | 3 | 34 | `1, 2, 3` |
| `t4e5am_tower_cfg` | object | 5 | 2392 | `2, 3, 4, 5, 6` |
| `t4o5ken_cfg` | object | 2 | 60 | `1, 2` |
| `t4r5ansport_goods_cfg` | object | 6 | 43 | `1, 2, 3, 4, 5, 6` |
| `t4r5avel_cfg` | object | 9 | 93 | `1, 2, 4, 5, 6, 7, 9, 10, …` |
| `td_attr_cfg` | object | 2 | 131 | `1, 4` |
| `td_buff_cfg` | object | 2 | 318 | `1, 2` |
| `td_effect_cfg` | object | 1 | 52 | `1` |
| `td_equip_cfg` | object | 11 | 2631 | `1, 2, 3, 4, 5, 9, 10, 11, …` |
| `td_hero_cfg` | object | 5 | 184 | `2, 3, 4, 5, 6` |
| `td_lev_cfg` | object | 3 | 121 | `2, 3, 4` |
| `td_magic_cfg` | object | 5 | 663 | `1, 2, 3, 4, 5` |
| `td_main_cfg` | object | 5 | 214 | `1, 2, 3, 4, 5` |
| `td_mainmon_cfg0` | object | 2 | 3150 | `1, 2` |
| `td_mainmon_cfg1` | object | 2 | 620 | `1, 2` |
| `td_mon_cfg` | object | 3 | 62 | `1, 2, 3` |
| `td_rank_cfg` | object | 4 | 31 | `1, 2, 3, 4` |
| `td_skill_cfg` | object | 4 | 2248 | `1, 2, 3, 4` |
| `td_skill_star_cfg` | object | 5 | 271 | `1, 2, 3, 4, 5` |
| `td_skillbank_cfg` | object | 1 | 209 | `1` |
| `td_skilllv_cfg` | object | 3 | 2063 | `1, 2, 3` |
| `td_stone_lottery_cfg` | object | 1 | 3 | `1` |
| `td_task_cfg` | object | 2 | 85 | `2, 3` |
| `td_weapon_cfg` | object | 6 | 290 | `1, 2, 3, 4, 5, 6` |
| `u4n5ion_cfg` | object | 7 | 71 | `1, 2, 3, 4, 5, 6, 7` |
| `v4i5p_cfg` | object | 4 | 276 | `1, 2, 3, 4` |
| `w4e5lfare_cfg` | object | 14 | 679 | `1, 2, 3, 4, 6, 7, 8, 9, …` |
| `y4y5_lottery_card_cfg` | object | 3 | 28 | `1, 2, 3` |
| `y4y5_luck_wish_cfg` | object | 3 | 19 | `1, 2, 3` |
| `y4y5_national_guess_cfg` | object | 2 | 36 | `1, 2` |
| `y4y5_national_shop_cfg` | object | 2 | 3091 | `1, 3` |
| `y4y5_national_single_cfg` | object | 1 | 20 | `1` |
| `y4y5_national_task_cfg` | object | 1 | 16 | `1` |
| `y4y5_tax_rank_cfg` | object | 3 | 3 | `1, 2, 3` |
| `y4y5_time_exchange_cfg` | object | 3 | 12 | `1, 2, 3` |
| `yy_acc_gift_cfg` | object | 2 | 14 | `1, 2` |
| `yy_act_calendar_cfg` | object | 2 | 61 | `2, 3` |
| `yy_act_share_cfg` | object | 1 | 8 | `2` |
| `yy_aim_reach_cfg` | object | 2 | 2353 | `1, 2` |
| `yy_aim_task_cfg` | object | 2 | 44 | `1, 2` |
| `yy_big_direct_cfg` | object | 1 | 1 | `2` |
| `yy_byp_boss_cfg` | object | 6 | 76 | `1, 2, 4, 5, 6, 9` |
| `yy_byp_token_cfg` | object | 4 | 99 | `1, 2, 3, 4` |
| `yy_christmas_recharge_cfg` | object | 3 | 130 | `1, 2, 3` |
| `yy_direct_buy_cfg` | object | 1 | 112 | `1` |
| `yy_fantasy_hero_cfg` | object | 5 | 860 | `1, 2, 3, 4, 5` |
| `yy_gh_direct_buy_cfg` | object | 3 | 204 | `1, 2, 3` |
| `yy_god_demon_trial_cfg` | object | 8 | 2110 | `1, 2, 4, 5, 6, 7, 8, 9` |
| `yy_gold_stone_cfg` | object | 1 | 8712 | `2` |
| `yy_guild_active_rank_cfg` | object | 1 | 6 | `2` |
| `yy_hero_acc_gift_cfg` | object | 2 | 15 | `1, 2` |
| `yy_hero_token_cfg` | object | 3 | 818 | `1, 2, 3` |
| `yy_hero_token_new_cfg` | object | 2 | 281 | `1, 3` |
| `yy_hero_trial_cfg` | object | 2 | 41 | `2, 3` |
| `yy_holiday_lottery_cfg` | object | 2 | 36 | `2, 4` |
| `yy_limited_exchange_cfg` | object | 2 | 819 | `2, 3` |
| `yy_limited_star_cfg` | object | 1 | 36 | `1` |
| `yy_lucky_cat_cfg` | object | 5 | 29 | `1, 2, 3, 4, 5` |
| `yy_multi_task_token_cfg` | object | 2 | 22 | `1, 4` |
| `yy_pub_cfg` | object | 1 | 45 | `1` |
| `yy_red_bag_cfg` | object | 2 | 7 | `1, 2` |
| `yy_repeat_lottery_cfg` | object | 1 | 11 | `2` |
| `yy_roll_dice_cfg` | object | 1 | 6 | `2` |
| `yy_seven_hero_cfg` | object | 1 | 42 | `2` |
| `yy_sf_first_charge_cfg` | object | 2 | 15 | `2, 3` |
| `yy_sf_nian_cfg` | object | 6 | 136 | `1, 5, 6, 7, 8, 9` |
| `yy_sf_recruit_cfg` | object | 1 | 180 | `3` |
| `yy_sf_sign_cfg` | object | 1 | 12 | `3` |
| `yy_star_turn_cfg` | object | 1 | 11 | `2` |
| `yy_wish_recruit_cfg` | object | 1 | 1400 | `3` |
| `yy_without_turn_cfg` | object | 2 | 12 | `1, 2` |
| `z4h5uan_book_cfg` | object | 5 | 1263 | `1, 2, 3, 4, 5` |

## 测试

```bash
cd private-server
node --test test/config/config.test.js
```

测试覆盖：197/197 成功加载且为 JSON 对象/数组（并与 197 个计划名单核对）、`get`/`has`/`source` 对带/不带 `.bin` 的处理、`all()` 为 Map、7 个更新表来源为 server_root 且与旧副本字节和 JSON 均不同、合成样本与真实样例的长度头/XOR/填充/可逆字节校验、server_root 缺失/损坏时回退 bcpzdir 并标注来源（临时目录测试，用后清理）。最近一次实测：6 个 test 全部通过。

> `node --test test/config/` 在 Node 24 会把目录当模块加载而报 `ERR_UNSUPPORTED_DIR_IMPORT`，请用上面的具体文件路径或由 shell 展开的 `node --test test/config/*.test.js`。
