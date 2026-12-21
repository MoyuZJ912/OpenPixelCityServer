# 协议语义参考（按系统组）

> 生成时间：2026-12-21T14:26:37.591Z
>
> 用途：给 systems worker 挑选优先实现的 C→S 协议。**分组沿用 group-assignment.json，未改动**；id 本身是混淆后的编号，语义为推测
>
> 依据来源（全部只读）：
> - 字段名：去掉 `xkpro.decoded.json` 字段名中的数字还原（如 `p2l3ayer_id`→`player_id`、`i2t3em_num`→`item_num`），原始字段名仍以协议表为准；
> - 客户端片段：`integration/protocol-usage.json` 的 `call`(bc1ToSer 发送)/`recv`(bc1ZcNet 注册回包)/`sendfn` 片段；
> - 控制器/模块：从片段里的 `XxxCtrl`/`XxxMdl` 名称，以及 bundle 中 `bc1ToSer/bc1ZcNet/bc1zcMes(id)` 最近的上一个 `System.register("chunks:///_virtual/<module>.ts")` 反推。
>
> 评分仅用于排序（模块/控制器/强字段/片段关键词加权），**不是运行时事实**；高价值列表是要优先看的候选，不代表已经实现。
>
> 当前注册表：仅 1424 个 handler；多数协议仍为 stub。各 id 的实时状态以 `coverage-matrix.json` 为准。

## 总览

| 组 | c1tos2 数量 | 当前已实现+partial | 高价值候选总数（去重） | 主题 |
|---|---:|---:|---:|---|
| core | 507 | 468 | 311 | 玩家/角色/主城、背包/物品、货币/资源、任务、邮件、英雄、装备 |
| battle | 296 | 282 | 115 | 战斗/结算、关卡/副本、竞技场、Boss/异兽/爬塔 |
| social | 343 | 339 | 121 | 公会/联盟、好友、聊天、排行榜、队伍/联合作战/世界 |
| economy | 350 | 335 | 190 | 商店/购买、抽卡/招募、活动、签到、充值/订单/支付、礼包/福利/奖励 |

> ws_auth（10000/10002/10004/10005/10006/11716）由 ws 网关处理，不在四组业务语义内，见文末。
> **跨组提示**：业务主题可能因自动分组规则散落到其它组（例如签到字段出现在 core/battle/social 的多个 id）。本指南主体仍按 group-assignment 分组；每个主题末尾的“其它组同主题候选”和跨组分布表会列出这些散落 id，实际归属不变。

## 主题 × 分配组 候选分布（含跨组命中，去重计数）

| 主题 | core | battle | social | economy | 合计 |
|---|---:|---:|---:|---:|---:|
| 玩家/角色/主城 | 133 | 49 | 40 | 30 | 252 |
| 背包/物品 | 114 | 14 | 22 | 26 | 176 |
| 货币/资源 | 12 | 4 | 10 | 12 | 38 |
| 任务 | 15 | 7 | 16 | 21 | 59 |
| 邮件 | 7 | 1 | 0 | 0 | 8 |
| 英雄 | 85 | 20 | 23 | 17 | 145 |
| 装备 | 42 | 8 | 7 | 11 | 68 |
| 战斗/结算 | 24 | 42 | 31 | 36 | 133 |
| 关卡/副本 | 25 | 74 | 38 | 51 | 188 |
| 竞技场 | 4 | 12 | 6 | 5 | 27 |
| Boss/异兽/爬塔 | 54 | 31 | 12 | 34 | 131 |
| 公会/联盟 | 12 | 33 | 36 | 4 | 85 |
| 好友 | 34 | 13 | 5 | 7 | 59 |
| 聊天 | 25 | 12 | 27 | 5 | 69 |
| 排行榜 | 25 | 28 | 57 | 31 | 141 |
| 队伍/联合作战/世界 | 49 | 61 | 33 | 13 | 156 |
| 商店/购买 | 32 | 8 | 16 | 55 | 111 |
| 抽卡/招募 | 5 | 1 | 0 | 4 | 10 |
| 活动 | 64 | 18 | 78 | 130 | 290 |
| 签到 | 9 | 7 | 6 | 10 | 32 |
| 充值/订单/支付 | 21 | 7 | 33 | 67 | 128 |
| 礼包/福利/奖励 | 38 | 15 | 45 | 79 | 177 |

# core 组（507 条）

组内高价值候选按主题列出，排序=语义证据强度。表格“依据”列直接给出命中字段/模块/控制器/片段关键词；
“回包”列表示 s1toc2 是否有同 id schema（无则 dispatch 占位忽略）；“状态”列为生成时的实时注册状态。

## 玩家/角色/主城（候选 133，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 11106 | 玩家/角色/主城 | 模块 playerctrl.ts；字段 player_name,career,realm；控制器 MainCityCtrl | call×3, recv×1 | 19 字段 | implemented |
| 16826 | 玩家/角色/主城 | 模块 maincityctrl.ts；字段 player_name；控制器 MainCityCtrl | sendfn×1, call×2, recv×1 | 1 字段 | implemented |
| 13315 | 玩家/角色/主城 | 模块 maincityctrl.ts；字段 skin_id；控制器 MainCityCtrl | call×3, recv×1 | 4 字段 | implemented |
| 11120 | 玩家/角色/主城 | 字段 player_name,career,realm | sendfn×1, call×1, recv×1 | 1 字段 | implemented |
| 13425 | 玩家/角色/主城 | 模块 maincityctrl.ts；字段 skin_id；控制器 MainCityCtrl | call×2, recv×1 | 4 字段 | implemented |
| 11611 | 玩家/角色/主城 | 字段 player_name,career,realm | 未引用 | 4 字段 | implemented |
| 12089 | 玩家/角色/主城 | 字段 career,realm,fashion_id | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 15435 | 玩家/角色/主城 | 字段 career,realm,fashion_id | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 12114 | 玩家/角色/主城 | 字段 career,realm,fashion_id | call×1, recv×1 | 3 字段 | implemented |
| 12001 | 玩家/角色/主城 | 字段 career,realm,fashion_id | call×1 | 29 字段 | implemented |
| 12002 | 玩家/角色/主城 | 字段 career,realm,fashion_id | recv×1 | 2 字段 | stub |
| 12000 | 玩家/角色/主城 | 字段 career,realm,fashion_id | 未引用 | 4 字段 | implemented |

其余候选（低置信/同主题）：11713, 11101, 13312, 15335, 21200, 11610, 12019, 11712, 13327, 13328, 15301, 21502, 21524, 15005, 11500, 15012, 18319, 13117, 13421, 15014, 15333, 15700, 16200, 22041, 23427, 23436, 13333, 16901, 13311, 11130, 11401, 11634, 11635, 12017, 12084, 12701, 13113, 13301, 13309, 15332, 16100, 18200, 22040, 22102, 22205, 22209, 22212, 22213, 22214, 22215, 23435, 23451, 23679, 30102, 30106, 30107, 12436, 12437, 13305, 13313, 13314, 13316, 13319, 13422, 15336, 16031, 18303, 18427, 22206, 22250, 22252, 22254, 23677, 12011, 13302, 11603, 13401, 16825, 21122, 11705, 11721, 11722, 11723, 12020, 12022, 12431, 13323, 10201, 11116, 11704, 11706, 11708, 11710, 11717, 11720, 13304, 13307, 13324, 13326, 13405, 13414, 13415, 13416, 13426, 13427, 13428, 13432, 10202, 11102, 11104, 11109, 11111, 11112, 11702, 11715, 11718, 11719, 13325, 13329, 13331, 13438

其它组同主题候选（供协调者/跨组实现参考，共 119 个，列前 30）：11118(economy), 11119(battle), 11602(social), 11640(social), 11703(economy), 11707(economy), 11709(economy), 11711(economy), 11714(economy), 12016(social), 12021(economy), 12098(battle), 12110(social), 12700(economy), 13300(battle), 13303(social), 13306(social), 13310(social), 13320(social), 13321(social), 13330(social), 13332(social), 13404(battle), 13417(battle), 13419(social), 13424(social), 13429(social), 13433(battle), 13434(economy), 13436(economy) 等

## 背包/物品（候选 114，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 12702 | 背包/物品 | 字段 item_list,item_base_id；控制器 BagCtrl；片段 bag | sendfn×1, call×1, recv×1 | 12 字段 | implemented |
| 15325 | 背包/物品 | 字段 item_num,item_base_id；控制器 BagCtrl；片段 bag | call×1, recv×1 | 4 字段 | partial |
| 12107 | 背包/物品 | 字段 item_list；控制器 BagCtrl；片段 bag | sendfn×1, call×3, recv×1 | 2 字段 | implemented |
| 12703 | 背包/物品 | 字段 item_num；控制器 BagCtrl；片段 bag | sendfn×1, call×1, recv×1 | 8 字段 | implemented |
| 12014 | 背包/物品 | 字段 item_gain；控制器 BagCtrl；片段 bag | sendfn×1, call×1, recv×1 | 5 字段 | implemented |
| 12081 | 背包/物品 | 字段 item_gain；控制器 BagCtrl；片段 bag | sendfn×1, call×1, recv×1 | 6 字段 | implemented |
| 23450 | 背包/物品 | 字段 item_base_id；控制器 BagCtrl；片段 bag | sendfn×1, call×1, recv×1 | 8 字段 | implemented |
| 23486 | 背包/物品 | 字段 item_bid；控制器 BagCtrl；片段 bag | sendfn×1, call×1, recv×1 | 7 字段 | implemented |
| 18445 | 背包/物品 | 字段 item_list；控制器 BagCtrl；片段 bag | call×1, recv×1 | 2 字段 | implemented |
| 21911 | 背包/物品 | 字段 item_num,items | sendfn×1, recv×1 | 8 字段 | implemented |
| 11312 | 背包/物品 | 模块 bagctrl.ts；字段 items | call×1, recv×1 | 4 字段 | implemented |
| 11401 | 背包/物品 | 字段 item；控制器 BagCtrl；片段 bag | call×2, recv×1 | 2 字段 | implemented |

其余候选（低置信/同主题）：12103, 12105, 23445, 23575, 12040, 16401, 16402, 15005, 12072, 12601, 13401, 15012, 16825, 16826, 21201, 12008, 12013, 12031, 12074, 12100, 12101, 12104, 12401, 12431, 12521, 12701, 12709, 12800, 12826, 12828, 12900, 13309, 15318, 15332, 15333, 15334, 15407, 15427, 16822, 18442, 21200, 21202, 21205, 22040, 22041, 22209, 23415, 23448, 23451, 23560, 23564, 23590, 23800, 31811, 12036, 12044, 12075, 15302, 15303, 15304, 15317, 15323, 15326, 15330, 15375, 15376, 16003, 16004, 16006, 16201, 16202, 16858, 18002, 18008, 18443, 18444, 21203, 22038, 23642, 31421, 32242, 32305, 12705, 12708, 12901, 12902, 21524, 32207, 11641, 11301, 11307, 11305, 12004, 12012, 12064, 12507, 12711, 12435, 12571, 13313, 11101, 11308

其它组同主题候选（供协调者/跨组实现参考，共 62 个，列前 30）：11602(social), 11640(social), 11801(economy), 11802(economy), 11803(economy), 12508(battle), 12700(economy), 12721(social), 12722(social), 13419(social), 15327(social), 15373(battle), 15420(battle), 15430(battle), 16001(battle), 16400(battle), 16500(economy), 16802(battle), 16850(battle), 16854(battle), 16855(battle), 18110(social), 18130(battle), 18410(social), 18447(battle), 20213(social), 20219(social), 20220(social), 21505(social), 21506(social) 等

## 货币/资源（候选 12，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 11101 | 货币/资源 | 字段 stage_gold,stage_diamond,charge_gold,gold | recv×1 | 62 字段 | implemented |
| 12420 | 货币/资源 | 字段 gold_times,is_use_gold | 未引用 | 6 字段 | stub |
| 12435 | 货币/资源 | 字段 gold_num；片段 gold | call×1, recv×1 | 3 字段 | implemented |
| 12702 | 货币/资源 | 字段 gold_times | sendfn×1, call×1, recv×1 | 12 字段 | implemented |
| 12703 | 货币/资源 | 字段 gold_times | sendfn×1, call×1, recv×1 | 8 字段 | implemented |
| 12705 | 货币/资源 | 字段 gold_times | sendfn×1, call×1, recv×1 | 8 字段 | implemented |
| 12711 | 货币/资源 | 字段 gold_times | sendfn×1, call×1, recv×1 | 6 字段 | partial |
| 13309 | 货币/资源 | 字段 money | call×2, recv×1 | 6 字段 | implemented |
| 23486 | 货币/资源 | 字段 money | sendfn×1, call×1, recv×1 | 7 字段 | implemented |
| 12037 | 货币/资源 | 字段 cost_coin | call×1, recv×1 | 2 字段 | implemented |
| 12710 | 货币/资源 | 字段 gold_times | sendfn×1 | 2 字段 | stub |
| 12421 | 货币/资源 | 字段 gold_times | 未引用 | 6 字段 | stub |

其它组同主题候选（供协调者/跨组实现参考，共 26 个）：12706(economy), 16800(battle), 16801(economy), 16804(battle), 16820(social), 16821(social), 16824(battle), 21120(social), 21139(social), 23141(social), 23142(social), 23413(social), 23454(economy), 23455(economy), 23479(social), 23480(economy), 23680(economy), 23681(economy), 31409(economy), 31413(economy), 31700(social), 31705(economy), 31724(economy), 32115(battle), 32116(social), 32403(economy)

## 任务（候选 15，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 16100 | 任务 | 模块 taskctrl.ts；字段 task_id,all_task_list | call×2, recv×1 | 6 字段 | implemented |
| 16200 | 任务 | 模块 taskctrl.ts；字段 task_list,task_val | call×2, recv×1 | 4 字段 | partial |
| 16030 | 任务 | 模块 maintaskctrl.ts；字段 task_list；片段 task | call×1, recv×1 | 2 字段 | implemented |
| 16020 | 任务 | 字段 task_id,task_list | call×1, recv×1 | 1 字段 | partial |
| 16101 | 任务 | 模块 taskctrl.ts；字段 task_id | call×1, recv×1 | 5 字段 | implemented |
| 16004 | 任务 | 字段 task_id | call×1, recv×1 | 4 字段 | implemented |
| 16031 | 任务 | 模块 maintaskctrl.ts；片段 task | call×1, recv×1 | 3 字段 | implemented |
| 23642 | 任务 | 字段 task_list；片段 task | call×1, recv×1 | 5 字段 | implemented |
| 32300 | 任务 | 字段 task_id；片段 task | call×1, recv×1 | 2 字段 | implemented |
| 13100 | 任务 | 字段 task_id | sendfn×1, call×1, recv×1 | 7 字段 | implemented |
| 13101 | 任务 | 字段 task_id | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 16201 | 任务 | 模块 taskctrl.ts | call×1, recv×1 | 4 字段 | implemented |

其余候选（低置信/同主题）：16202, 13002, 13102

其它组同主题候选（供协调者/跨组实现参考，共 44 个，列前 30）：13000(social), 13001(social), 15663(battle), 16000(battle), 16001(battle), 16021(battle), 16022(battle), 16102(economy), 16500(economy), 16501(economy), 18121(social), 18122(economy), 18211(social), 18212(social), 18330(battle), 18421(economy), 18422(economy), 21712(social), 21912(social), 21916(social), 23418(social), 23419(economy), 23481(economy), 23483(economy), 23511(social), 23513(social), 23533(social), 23555(economy), 23577(economy), 23579(social) 等

## 邮件（候选 7，列出 7）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 11401 | 邮件 | 模块 mailctrl.ts；字段 mails；控制器 MailCtrl；片段 mail | call×2, recv×1 | 2 字段 | implemented |
| 11402 | 邮件 | 模块 mailctrl.ts；控制器 MailCtrl；片段 mail | call×1, recv×1 | 1 字段 | implemented |
| 15005 | 邮件 | 控制器 MailCtrl；片段 mail | sendfn×1, call×3, recv×1 | 1 字段 | implemented |
| 15012 | 邮件 | 控制器 MailCtrl；片段 mail | sendfn×1, call×2, recv×1 | 1 字段 | implemented |
| 11403 | 邮件 | 模块 mailctrl.ts | call×1, recv×1 | 1 字段 | implemented |
| 11404 | 邮件 | 模块 mailctrl.ts | call×1, recv×1 | 1 字段 | implemented |
| 11405 | 邮件 | 模块 mailctrl.ts | call×1, recv×1 | 3 字段 | implemented |

其它组同主题候选（供协调者/跨组实现参考，共 1 个）：15300(battle)

## 英雄（候选 85，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 11120 | 英雄 | 字段 hero_id,hero_list,hero_fc | sendfn×1, call×1, recv×1 | 1 字段 | implemented |
| 12004 | 英雄 | 模块 heroctrl.ts；字段 hero_id,hero_ids | call×2, recv×1 | 6 字段 | partial |
| 12530 | 英雄 | 字段 hero_id,hero_list,hero_pos | sendfn×1, call×1, recv×1 | 7 字段 | implemented |
| 13315 | 英雄 | 字段 hero_id,heros；片段 hero | call×3, recv×1 | 4 字段 | implemented |
| 12022 | 英雄 | 模块 heroctrl.ts；字段 hero_id；片段 hero | sendfn×1, call×1, recv×1 | 4 字段 | partial |
| 12431 | 英雄 | 字段 hero_id,hero_ids；片段 hero | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 13425 | 英雄 | 字段 hero_id,heros；片段 hero | call×2, recv×1 | 4 字段 | implemented |
| 13316 | 英雄 | 字段 hero_id,heros；片段 hero | call×1, recv×1 | 6 字段 | implemented |
| 12068 | 英雄 | 模块 heroctrl.ts；字段 hero_id | sendfn×1, call×2, recv×1 | 7 字段 | implemented |
| 13312 | 英雄 | 字段 hero_id,hero_ids | call×3, recv×1 | 12 字段 | implemented |
| 12012 | 英雄 | 字段 hero_id,hero_ids | sendfn×1, call×1, recv×1 | 4 字段 | partial |
| 12019 | 英雄 | 模块 heroctrl.ts；字段 hero_base_id | sendfn×1, call×1, recv×1 | 2 字段 | implemented |

其余候选（低置信/同主题）：12020, 12055, 12057, 12069, 12521, 15435, 12062, 11101, 12090, 12031, 12033, 21524, 12040, 32247, 32248, 32249, 12083, 11106, 12072, 12601, 16826, 12005, 12063, 12064, 12065, 12074, 12078, 12081, 12086, 12087, 12088, 12089, 12091, 12092, 12210, 12211, 12212, 12701, 12702, 12703, 12704, 12708, 12823, 12900, 12903, 15700, 23447, 12003, 12023, 12030, 12032, 12071, 12082, 12112, 12113, 12114, 12821, 13307, 16901, 22235, 22236, 12001, 12002, 12006, 12007, 12011, 11604, 11610, 11611, 11617, 11633, 12058, 12059

其它组同主题候选（供协调者/跨组实现参考，共 60 个，列前 30）：11714(economy), 12009(social), 12016(social), 12021(economy), 12085(economy), 12110(social), 13330(social), 13332(social), 13404(battle), 13424(social), 13429(social), 15360(battle), 15368(battle), 15386(battle), 15387(battle), 15437(battle), 15438(battle), 15444(battle), 15445(social), 15446(battle), 15602(battle), 15603(social), 15607(battle), 15638(battle), 15701(battle), 15703(battle), 15904(battle), 16300(social), 16301(battle), 16806(battle) 等

## 装备（候选 42，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 11106 | 装备 | 字段 gear_id,gear_list,gear_pos,gear_star | call×3, recv×1 | 19 字段 | implemented |
| 11120 | 装备 | 字段 gear_id,gear_list,gear_pos,gear_star | sendfn×1, call×1, recv×1 | 1 字段 | implemented |
| 12089 | 装备 | 字段 gear_id,gear_list,gear_pos,gear_star | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 12114 | 装备 | 字段 gear_id,gear_list,gear_pos,gear_star | call×1, recv×1 | 3 字段 | implemented |
| 12001 | 装备 | 字段 gear_id,gear_list,gear_pos,gear_star | call×1 | 29 字段 | implemented |
| 12002 | 装备 | 字段 gear_id,gear_list,gear_pos,gear_star | recv×1 | 2 字段 | stub |
| 11611 | 装备 | 字段 gear_id,gear_list,gear_pos,gear_star | 未引用 | 4 字段 | implemented |
| 12000 | 装备 | 字段 gear_id,gear_list,gear_pos,gear_star | 未引用 | 4 字段 | implemented |
| 12539 | 装备 | 模块 gearctrl.ts；字段 gear_id；片段 gear | sendfn×1, call×1, recv×1 | 9 字段 | implemented |
| 12541 | 装备 | 模块 gearctrl.ts；字段 gear_id；片段 gear | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 12542 | 装备 | 模块 gearctrl.ts；字段 gear_id；片段 gear | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 12548 | 装备 | 模块 gearctrl.ts；字段 gear_id；片段 gear | sendfn×1, call×1, recv×1 | 6 字段 | implemented |

其余候选（低置信/同主题）：12530, 12004, 12033, 12503, 12538, 12546, 12547, 12032, 12039, 32215, 32218, 12031, 12501, 12504, 12505, 12506, 12507, 12521, 12522, 12523, 12524, 12525, 12531, 12036, 12037, 12038, 12040, 11101, 12011, 11633

其它组同主题候选（供协调者/跨组实现参考，共 26 个）：12110(social), 12502(economy), 12508(battle), 12509(battle), 12534(social), 12535(social), 12540(economy), 12543(economy), 12544(economy), 12545(economy), 15386(battle), 15387(battle), 15607(battle), 15703(battle), 18402(economy), 20201(battle), 20210(social), 21708(social), 30020(economy), 30040(social), 30103(economy), 30207(economy), 31700(social), 31702(battle), 31714(economy), 31716(economy)

# battle 组（296 条）

组内高价值候选按主题列出，排序=语义证据强度。表格“依据”列直接给出命中字段/模块/控制器/片段关键词；
“回包”列表示 s1toc2 是否有同 id schema（无则 dispatch 占位忽略）；“状态”列为生成时的实时注册状态。

## 战斗/结算（候选 42，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 15607 | 战斗/结算 | 字段 battle_type,round_max,round_end,anger | recv×1 | 15 字段 | implemented |
| 15703 | 战斗/结算 | 字段 battle_type,round_max,round_end,anger | recv×1 | 9 字段 | stub |
| 15386 | 战斗/结算 | 字段 anger,maphp,is_die,stand | 未引用 | 7 字段 | implemented |
| 15387 | 战斗/结算 | 字段 anger,maphp,is_die,stand | 未引用 | 12 字段 | implemented |
| 16900 | 战斗/结算 | 字段 anger,buff_id | sendfn×1, call×2, recv×1 | 10 字段 | implemented |
| 15360 | 战斗/结算 | 字段 hurt,is_skip | sendfn×1, call×1, recv×1 | 8 字段 | implemented |
| 16802 | 战斗/结算 | 字段 battle_times,is_battle_skip | sendfn×1, call×1, recv×1 | 5 字段 | implemented |
| 18207 | 战斗/结算 | 字段 is_skip；片段 battle,round | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 15408 | 战斗/结算 | 字段 hurt | call×1, recv×1 | 1 字段 | implemented |
| 16806 | 战斗/结算 | 字段 replay_id | sendfn×1, call×2, recv×1 | 1 字段 | implemented |
| 18001 | 战斗/结算 | 字段 hurt | call×3, recv×1 | 12 字段 | implemented |
| 18330 | 战斗/结算 | 字段 target_value | call×3, recv×1 | 3 字段 | implemented |

其余候选（低置信/同主题）：21600, 15367, 15653, 16800, 16850, 16851, 16906, 18115, 18204, 21501, 21523, 23539, 23660, 23661, 23690, 30021, 30204, 15904, 16904, 18320, 18415, 18440, 21610, 16857, 18304, 18305, 18306, 18323, 15368, 18437

其它组同主题候选（供协调者/跨组实现参考，共 91 个，列前 30）：11120(core), 11714(economy), 12016(social), 12046(core), 12081(core), 12082(core), 12083(core), 13315(core), 13425(core), 15407(core), 15700(core), 16030(core), 16801(economy), 16820(social), 16821(social), 16822(core), 16826(core), 16901(core), 18006(social), 18121(social), 18211(social), 18301(social), 18303(core), 18312(core), 18313(social), 18314(core), 18315(core), 18316(core), 18317(core), 18318(social) 等

## 关卡/副本（候选 74，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 31408 | 关卡/副本 | 模块 kingwarctrl.ts；字段 star_stage,record_id | call×2, recv×1 | 6 字段 | implemented |
| 15405 | 关卡/副本 | 字段 boss_id,boss_base；控制器 DmblCtrl | sendfn×1, call×3, recv×1 | 16 字段 | implemented |
| 31404 | 关卡/副本 | 模块 kingwarctrl.ts；字段 stage_list,record_id | call×1, recv×1 | 2 字段 | implemented |
| 32240 | 关卡/副本 | 字段 stage_id,stage_list,dun_stage_id,dun_stage_list | call×2, recv×1 | 12 字段 | implemented |
| 15380 | 关卡/副本 | 字段 boss_id,boss_list,boss_base,boss_start_time | 未引用 | 16 字段 | implemented |
| 11119 | 关卡/副本 | 控制器 BdgnCtrl,PeakCtrl | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 15638 | 关卡/副本 | 字段 star_stage,record_id | sendfn×1, call×1, recv×1 | 6 字段 | implemented |
| 23539 | 关卡/副本 | 字段 boss_id；控制器 DmblCtrl；片段 boss | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 23661 | 关卡/副本 | 字段 boss_id；控制器 DmblCtrl；片段 boss | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 31407 | 关卡/副本 | 模块 kingwarctrl.ts；字段 record_id | call×3, recv×1 | 1 字段 | implemented |
| 16800 | 关卡/副本 | 字段 dun_id；控制器 FieldCtrl | sendfn×1, call×1, recv×1 | 1 字段 | implemented |
| 16802 | 关卡/副本 | 字段 dun_id；控制器 DmblCtrl | sendfn×1, call×1, recv×1 | 5 字段 | implemented |

其余候选（低置信/同主题）：16902, 23660, 21606, 31416, 13437, 15602, 16806, 18330, 20201, 15360, 15632, 15701, 16839, 15703, 15388, 18202, 16400, 16900, 18108, 12080, 12808, 12809, 16827, 18115, 18203, 18204, 18207, 18310, 30021, 11501, 13417, 15901, 15905, 16001, 18336, 18337, 18415, 32012, 32013, 31400, 15653, 15702, 16805, 16807, 16824, 16831, 16833, 16834, 16835, 16836, 16850, 16851, 16853, 16906, 31405, 16904, 16905, 32115, 32118, 15383, 16804, 16856

其它组同主题候选（供协调者/跨组实现参考，共 114 个，列前 30）：11401(core), 12004(core), 12015(social), 12016(social), 12081(core), 12110(social), 12401(core), 12404(core), 12407(core), 15407(core), 15409(social), 15603(social), 15700(core), 16020(core), 16801(economy), 16820(social), 16821(social), 16822(core), 16825(core), 16826(core), 16830(core), 16858(core), 16901(core), 18128(economy), 18206(social), 18209(social), 18210(social), 18211(social), 18215(economy), 18222(economy) 等

## 竞技场（候选 12，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 31400 | 竞技场 | 字段 rank；控制器 ArenaCtrl；片段 arena | call×3, recv×1 | 3 字段 | implemented |
| 31405 | 竞技场 | 字段 rank；控制器 ArenaCtrl；片段 arena | call×2, recv×1 | 4 字段 | implemented |
| 21600 | 竞技场 | 模块 arenactrl.ts；字段 rank；片段 arena | call×3, recv×1 | 19 字段 | implemented |
| 15701 | 竞技场 | 控制器 ArenaCtrl；片段 arena | sendfn×1, call×1, recv×1 | 9 字段 | implemented |
| 21700 | 竞技场 | 控制器 ArenaCtrl；片段 arena | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 21701 | 竞技场 | 控制器 ArenaCtrl；片段 arena | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 30202 | 竞技场 | 控制器 ArenaCtrl；片段 arena | sendfn×1, call×1, recv×1 | 2 字段 | implemented |
| 21601 | 竞技场 | 模块 arenactrl.ts；片段 arena | call×1, recv×1 | 2 字段 | implemented |
| 21603 | 竞技场 | 模块 arenactrl.ts | call×1, recv×1 | 2 字段 | implemented |
| 21606 | 竞技场 | 模块 arenactrl.ts | call×1, recv×1 | 1 字段 | implemented |
| 21610 | 竞技场 | 模块 arenactrl.ts | call×1, recv×1 | 3 字段 | implemented |
| 15446 | 竞技场 | 字段 tar_player_id | recv×1 | 24 字段 | partial |

其它组同主题候选（供协调者/跨组实现参考，共 15 个）：11101(core), 11601(social), 11602(social), 11608(core), 11615(core), 11714(economy), 15445(social), 21605(social), 21611(social), 21615(social), 31800(economy), 31806(economy), 31811(core), 32000(economy), 32007(economy)

## Boss/异兽/爬塔（候选 31，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 15632 | Boss/异兽/爬塔 | 字段 beast_id,beast_star,beast_lev,beast_pos；片段 beast | sendfn×1, call×1, recv×1 | 1 字段 | implemented |
| 15638 | Boss/异兽/爬塔 | 字段 beast_id,beast_star,beast_lev,beast_pos；片段 beast | sendfn×1, call×1, recv×1 | 6 字段 | implemented |
| 31408 | Boss/异兽/爬塔 | 字段 beast_id,beast_star,beast_lev,beast_pos | call×2, recv×1 | 6 字段 | implemented |
| 12441 | Boss/异兽/爬塔 | 模块 beastctrl.ts；字段 beast_id；片段 beast | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 12445 | Boss/异兽/爬塔 | 模块 beastctrl.ts；字段 beast_id；片段 beast | sendfn×1, call×1, recv×1 | 6 字段 | implemented |
| 16802 | Boss/异兽/爬塔 | 模块 towerctrl.ts；片段 tower | sendfn×1, call×1, recv×1 | 5 字段 | implemented |
| 32240 | Boss/异兽/爬塔 | 模块 towerdefctrl.ts；片段 tower | call×2, recv×1 | 12 字段 | implemented |
| 15405 | Boss/异兽/爬塔 | 模块 armybossctrl.ts | sendfn×1, call×3, recv×1 | 16 字段 | implemented |
| 23100 | Boss/异兽/爬塔 | 模块 towerctrl.ts | sendfn×1, call×3, recv×1 | 7 字段 | implemented |
| 16806 | Boss/异兽/爬塔 | 模块 towerctrl.ts | sendfn×1, call×2, recv×1 | 1 字段 | implemented |
| 20201 | Boss/异兽/爬塔 | 字段 boss_reward | call×3, recv×1 | 13 字段 | implemented |
| 12444 | Boss/异兽/爬塔 | 模块 beastctrl.ts | sendfn×1, call×1, recv×1 | 3 字段 | implemented |

其余候选（低置信/同主题）：12446, 12707, 16800, 16805, 16807, 16850, 16851, 16853, 16854, 16855, 23660, 31702, 15408, 15412, 32273, 32281, 16857, 32272, 15380

其它组同主题候选（供协调者/跨组实现参考，共 100 个，列前 30）：11101(core), 11106(core), 11120(core), 11617(core), 11633(core), 11714(economy), 12015(social), 12045(core), 12048(core), 12049(core), 12056(core), 12401(core), 12402(core), 12403(core), 12404(core), 12406(core), 12407(core), 12408(core), 12409(core), 12423(social), 12424(economy), 12425(core), 12426(core), 12431(core), 12432(core), 12433(core), 12434(core), 12435(core), 12436(core), 12437(core) 等

# social 组（343 条）

组内高价值候选按主题列出，排序=语义证据强度。表格“依据”列直接给出命中字段/模块/控制器/片段关键词；
“回包”列表示 s1toc2 是否有同 id schema（无则 dispatch 占位忽略）；“状态”列为生成时的实时注册状态。

## 公会/联盟（候选 36，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 22001 | 公会/联盟 | 模块 unionctrl.ts；字段 guild_name,guild_post,guild_srv_id,union_post | sendfn×1, call×1 | 1 字段 | implemented |
| 22004 | 公会/联盟 | 模块 unionctrl.ts；字段 guild_id,guild_post,union_id,union_post | sendfn×1, call×1 | 3 字段 | implemented |
| 22002 | 公会/联盟 | 模块 unionctrl.ts；字段 union_id,union_name,union_lev,union_flag | sendfn×1, call×1 | 1 字段 | implemented |
| 22003 | 公会/联盟 | 模块 unionctrl.ts；字段 guild_id,guild_name,guild_lev,guild_flag | sendfn×1, call×1 | 2 字段 | implemented |
| 22015 | 公会/联盟 | 模块 unionctrl.ts；字段 union_id,union_name,union_lev,union_flag | sendfn×1, call×1 | 12 字段 | implemented |
| 11640 | 公会/联盟 | 字段 guild_id,guild_post,guild_rank | call×2, recv×1 | 1 字段 | implemented |
| 15337 | 公会/联盟 | 字段 guild_id,guild_name,guild_invite_list | call×2, recv×1 | 1 字段 | implemented |
| 15677 | 公会/联盟 | 字段 guild_id,guild_name,guild_list | sendfn×1, call×1, recv×1 | 1 字段 | implemented |
| 22005 | 公会/联盟 | 模块 unionctrl.ts；字段 union_name,union_count | sendfn×1, call×1 | 4 字段 | implemented |
| 22000 | 公会/联盟 | 字段 guild_id,guild_name,guild_list,guild_lev | sendfn×1 | 17 字段 | implemented |
| 22016 | 公会/联盟 | 模块 unionctrl.ts；控制器 UnionCtrl；片段 union | sendfn×1, call×1 | 2 字段 | implemented |
| 15306 | 公会/联盟 | 字段 guild_id,guild_list | call×3, recv×1 | 1 字段 | implemented |

其余候选（低置信/同主题）：15341, 21713, 22013, 15651, 15654, 15676, 22006, 22007, 22008, 22009, 22011, 23570, 18210, 11650, 23543, 23665, 31700, 32266, 18201, 15650, 18125, 15406, 22010, 22012

其它组同主题候选（供协调者/跨组实现参考，共 49 个，列前 30）：11101(core), 11106(core), 11120(core), 11500(core), 11641(core), 11714(economy), 15000(battle), 15001(battle), 15005(core), 15011(battle), 15012(core), 15300(battle), 15301(core), 15302(core), 15338(battle), 15339(battle), 15340(battle), 15351(battle), 15380(battle), 15381(battle), 15382(battle), 15384(battle), 15405(battle), 15408(battle), 15421(battle), 15426(battle), 15430(battle), 15435(core), 15438(battle), 15442(battle) 等

## 好友（候选 5，列出 5）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 30040 | 好友 | 字段 relation,lover_units；片段 friend | call×1, recv×1 | 8 字段 | implemented |
| 21708 | 好友 | 字段 relation,lover_units | recv×1 | 12 字段 | implemented |
| 13322 | 好友 | 模块 xkcfrdctrl.ts | call×2, recv×1 | 1 字段 | implemented |
| 13317 | 好友 | 模块 xkcfrdctrl.ts | call×1, recv×1 | 3 字段 | implemented |
| 13318 | 好友 | 模块 xkcfrdctrl.ts | call×1, recv×1 | 1 字段 | implemented |

其它组同主题候选（供协调者/跨组实现参考，共 54 个，列前 30）：13100(core), 13101(core), 13102(core), 13103(core), 13104(core), 13105(core), 13106(core), 13107(core), 13108(core), 13109(core), 13110(core), 13111(core), 13112(core), 13113(core), 13114(core), 13115(core), 13116(core), 13117(core), 13118(core), 13119(core), 13120(core), 13121(core), 13122(core), 13123(core), 13124(core), 13125(core), 15001(battle), 15002(core), 15003(battle), 15005(core) 等

## 聊天（候选 27，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 11602 | 聊天 | 模块 chatctrl.ts；字段 msg_list,channel；控制器 ChatCtrl；片段 chat | call×2, recv×1 | 2 字段 | implemented |
| 15445 | 聊天 | 模块 chatctrl.ts；字段 msg_list；控制器 ChatCtrl；片段 chat | call×2, recv×1 | 1 字段 | implemented |
| 31909 | 聊天 | 字段 channel；控制器 ChatCtrl；片段 chat | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 15327 | 聊天 | 模块 chatctrl.ts；控制器 ChatCtrl；片段 chat | call×3, recv×1 | 1 字段 | implemented |
| 22035 | 聊天 | 模块 chatctrl.ts；控制器 ChatCtrl；片段 chat | call×3, recv×1 | 1 字段 | implemented |
| 11640 | 聊天 | 模块 chatctrl.ts；控制器 ChatCtrl；片段 chat | call×2, recv×1 | 1 字段 | implemented |
| 11601 | 聊天 | 模块 chatctrl.ts；字段 channel | sendfn×1, call×3, recv×1 | 2 字段 | implemented |
| 11650 | 聊天 | 模块 chatctrl.ts；字段 channel | sendfn×1, call×1, recv×1 | 5 字段 | implemented |
| 31908 | 聊天 | 字段 msg；控制器 ChatCtrl；片段 chat | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 31410 | 聊天 | 字段 msg；控制器 ChatCtrl；片段 chat | call×1, recv×1 | 2 字段 | implemented |
| 15324 | 聊天 | 控制器 ChatCtrl；片段 chat | call×3, recv×1 | 4 字段 | partial |
| 15337 | 聊天 | 控制器 ChatCtrl；片段 chat | call×2, recv×1 | 1 字段 | implemented |

其余候选（低置信/同主题）：15400, 15650, 31423, 31906, 31422, 32116, 31910, 11642, 21532, 22036, 22039, 22042, 21525, 21528, 21529

其它组同主题候选（供协调者/跨组实现参考，共 42 个，列前 30）：11603(core), 11607(core), 11608(core), 11609(core), 11610(core), 11612(core), 11615(core), 11616(core), 11618(core), 11619(core), 11632(core), 11634(core), 11635(core), 11641(core), 12044(core), 15005(core), 15012(core), 15301(core), 15328(battle), 15330(core), 15331(battle), 15332(core), 15333(core), 15342(battle), 15399(battle), 15446(battle), 15635(battle), 15637(battle), 15638(battle), 15639(battle) 等

## 排行榜（候选 57，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 23495 | 排行榜 | 字段 rank,rank_list,max_rank,min_rank | 未引用 | 16 字段 | partial |
| 15650 | 排行榜 | 字段 guild_rank,player_rank,active_rank | sendfn×1, call×1, recv×1 | 7 字段 | implemented |
| 23485 | 排行榜 | 字段 self_rank,max_rank,min_rank | sendfn×1, call×1, recv×1 | 6 字段 | implemented |
| 18201 | 排行榜 | 字段 rank,guild_rank | sendfn×1, call×3, recv×1 | 11 字段 | implemented |
| 21713 | 排行榜 | 字段 rank,rank_list | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 11640 | 排行榜 | 字段 rank,guild_rank | call×2, recv×1 | 1 字段 | implemented |
| 13003 | 排行榜 | 字段 rank,rank_ratio | sendfn×1, call×1, recv×1 | 1 字段 | implemented |
| 15423 | 排行榜 | 字段 rank,my_rank | sendfn×1, call×1, recv×1 | 8 字段 | implemented |
| 15651 | 排行榜 | 字段 rank,self_rank | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 15676 | 排行榜 | 字段 rank,self_rank | sendfn×1, call×1, recv×1 | 8 字段 | implemented |
| 18334 | 排行榜 | 字段 rank_pos,realm_rank_pos；片段 rank | call×2, recv×1 | 7 字段 | implemented |
| 21921 | 排行榜 | 字段 rank,rank_val | sendfn×1, call×1, recv×1 | 1 字段 | implemented |

其余候选（低置信/同主题）：21922, 23409, 23443, 23530, 22021, 22027, 23510, 21709, 21702, 21708, 15611, 32121, 18209, 18210, 11642, 18111, 18125, 23543, 23570, 23665, 15406, 12110, 13001, 15422, 18308, 20210, 21503, 21507, 21511, 21521, 21526, 21527, 31700, 31803, 15401, 18309, 18411, 21918, 32266, 13005, 18006, 32265, 13000, 21704, 23499

其它组同主题候选（供协调者/跨组实现参考，共 84 个，列前 30）：11106(core), 11120(core), 11500(core), 11501(battle), 11502(core), 11503(core), 11610(core), 11611(core), 11641(core), 11714(economy), 12000(core), 12001(core), 12002(core), 12089(core), 12114(core), 13122(core), 13200(core), 15333(core), 15360(battle), 15368(battle), 15370(battle), 15381(battle), 15382(battle), 15384(battle), 15388(battle), 15405(battle), 15430(battle), 15600(battle), 15602(battle), 15604(battle) 等

## 队伍/联合作战/世界（候选 33，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 15612 | 队伍/联合作战/世界 | 控制器 ArmyCtrl | call×1, recv×1 | 3 字段 | implemented |
| 21615 | 队伍/联合作战/世界 | 控制器 FworldCtrl | call×1, recv×1 | 3 字段 | implemented |
| 15306 | 队伍/联合作战/世界 | 模块 armyctrl.ts | call×3, recv×1 | 1 字段 | implemented |
| 15324 | 队伍/联合作战/世界 | 模块 armyctrl.ts | call×3, recv×1 | 4 字段 | partial |
| 15341 | 队伍/联合作战/世界 | 模块 armyctrl.ts | call×3, recv×1 | 1 字段 | implemented |
| 13001 | 队伍/联合作战/世界 | 模块 armyctrl.ts | sendfn×1, call×1, recv×1 | 7 字段 | implemented |
| 13003 | 队伍/联合作战/世界 | 模块 armyctrl.ts | sendfn×1, call×1, recv×1 | 1 字段 | implemented |
| 13004 | 队伍/联合作战/世界 | 模块 armyctrl.ts | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 13005 | 队伍/联合作战/世界 | 模块 armyctrl.ts | sendfn×1, call×1, recv×1 | 1 字段 | implemented |
| 15337 | 队伍/联合作战/世界 | 模块 armyctrl.ts | call×2, recv×1 | 1 字段 | implemented |
| 15364 | 队伍/联合作战/世界 | 模块 armyctrl.ts | sendfn×1, call×1, recv×1 | 2 字段 | implemented |
| 15365 | 队伍/联合作战/世界 | 模块 armyctrl.ts | sendfn×1, call×1, recv×1 | 3 字段 | implemented |

其余候选（低置信/同主题）：15400, 15422, 15423, 15650, 15651, 15654, 15676, 15677, 22802, 22803, 22804, 22805, 22806, 22807, 22809, 15401, 15406, 15409, 22800, 13006, 22801

其它组同主题候选（供协调者/跨组实现参考，共 123 个，列前 30）：10101(core), 11101(core), 11401(core), 13002(core), 13105(core), 13107(core), 13119(core), 13120(core), 13122(core), 13200(core), 13201(core), 13202(core), 13203(core), 13204(core), 13205(core), 15300(battle), 15301(core), 15302(core), 15303(core), 15304(core), 15305(battle), 15307(core), 15308(core), 15309(battle), 15310(battle), 15311(battle), 15312(battle), 15313(battle), 15317(core), 15318(core) 等

# economy 组（350 条）

组内高价值候选按主题列出，排序=语义证据强度。表格“依据”列直接给出命中字段/模块/控制器/片段关键词；
“回包”列表示 s1toc2 是否有同 id schema（无则 dispatch 占位忽略）；“状态”列为生成时的实时注册状态。

## 商店/购买（候选 55，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 23430 | 商店/购买 | 字段 goods,buy_statue,buy_cost,buy_exp | sendfn×1, call×1, recv×1 | 12 字段 | implemented |
| 31705 | 商店/购买 | 字段 shop_level,goods,is_buy | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 32007 | 商店/购买 | 字段 buy_times,left_buy_times；片段 buy | call×1, recv×1 | 5 字段 | implemented |
| 18102 | 商店/购买 | 字段 shop_list,shop_events | sendfn×1, call×3, recv×1 | 14 字段 | implemented |
| 18128 | 商店/购买 | 字段 goods,is_buy | sendfn×1, call×3, recv×1 | 1 字段 | implemented |
| 18215 | 商店/购买 | 字段 goods,is_buy | sendfn×1, call×2, recv×1 | 1 字段 | partial |
| 18402 | 商店/购买 | 字段 shop_list,shop_events | call×3, recv×1 | 20 字段 | implemented |
| 18428 | 商店/购买 | 字段 goods,is_buy | call×3, recv×1 | 1 字段 | partial |
| 23131 | 商店/购买 | 字段 buy_times,is_buy | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 23425 | 商店/购买 | 字段 goods,is_buy | sendfn×1, call×1, recv×1 | 2 字段 | implemented |
| 23454 | 商店/购买 | 字段 buy_times,buy_lev | sendfn×1, call×1, recv×1 | 16 字段 | implemented |
| 23680 | 商店/购买 | 字段 buy_times,buy_lev | sendfn×1, call×1, recv×1 | 16 字段 | implemented |

其余候选（低置信/同主题）：27501, 27503, 31726, 23467, 23604, 23613, 23624, 23634, 32000, 32341, 12723, 23555, 23557, 23597, 23685, 23687, 13420, 23644, 32102, 32105, 21130, 21133, 23132, 23416, 23433, 23434, 23457, 23477, 23478, 23583, 23595, 23683, 27502, 30201, 30212, 31900, 31901, 31902, 32100, 32245, 32401, 32345, 32347

其它组同主题候选（供协调者/跨组实现参考，共 56 个，列前 30）：11301(core), 12062(core), 12066(core), 12501(core), 12506(core), 12702(core), 12704(core), 12705(core), 12707(battle), 12720(social), 13200(core), 13201(core), 13202(core), 13204(core), 13421(core), 15360(battle), 15365(social), 16000(battle), 16007(battle), 16020(core), 16022(battle), 16401(core), 16402(core), 16830(core), 16834(battle), 20213(social), 20220(social), 21149(social), 21200(core), 21201(core) 等

## 抽卡/招募（候选 4，列出 4）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 23469 | 抽卡/招募 | 字段 wish_times,ex_wish_times,ex_wish_times_max,today_wish | sendfn×1, call×1, recv×1 | 8 字段 | implemented |
| 23470 | 抽卡/招募 | 字段 wish_times,ex_wish_times,ex_wish_times_max | sendfn×1, call×1, recv×1 | 8 字段 | implemented |
| 32325 | 抽卡/招募 | 字段 lottery_times；片段 lottery | call×1, recv×1 | 4 字段 | implemented |
| 12700 | 抽卡/招募 | 模块 recruitctrl.ts | sendfn×1, call×1, recv×1 | 1 字段 | implemented |

其它组同主题候选（供协调者/跨组实现参考，共 6 个）：12420(core), 12701(core), 12900(core), 12902(core), 12906(core), 15300(battle)

## 活动（候选 130，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 23424 | 活动 | 模块 actctrl.ts；字段 activity_id；片段 activity,act | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 23458 | 活动 | 模块 actctrl.ts；字段 activity_id；片段 activity,act | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 23535 | 活动 | 模块 actctrl.ts；字段 activity_id；片段 activity,act | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 23536 | 活动 | 模块 actctrl.ts；字段 activity_id；片段 activity,act | sendfn×1, call×1, recv×1 | 2 字段 | implemented |
| 23555 | 活动 | 模块 actctrl.ts；字段 activity_id；片段 activity,act | sendfn×1, call×1, recv×1 | 8 字段 | implemented |
| 23556 | 活动 | 模块 actctrl.ts；字段 activity_id；片段 activity,act | sendfn×1, call×1, recv×1 | 5 字段 | implemented |
| 23557 | 活动 | 模块 actctrl.ts；字段 activity_id；片段 activity,act | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 23558 | 活动 | 模块 actctrl.ts；字段 activity_id；片段 activity,act | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 23576 | 活动 | 模块 actctrl.ts；字段 activity_id；片段 activity,act | sendfn×1, call×1, recv×1 | 4 字段 | partial |
| 23577 | 活动 | 模块 actctrl.ts；字段 activity_id；片段 activity,act | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 23583 | 活动 | 模块 actctrl.ts；字段 activity_id；片段 activity,act | sendfn×1, call×1, recv×1 | 2 字段 | implemented |
| 23584 | 活动 | 模块 actctrl.ts；字段 activity_id；片段 activity,act | sendfn×1, call×1, recv×1 | 4 字段 | implemented |

其余候选（低置信/同主题）：23591, 23595, 23596, 23597, 23650, 23685, 23686, 23687, 23688, 23691, 23692, 23695, 23699, 32335, 23601, 23602, 23603, 23604, 23605, 23611, 23612, 23613, 23614, 23621, 23622, 23623, 23624, 23625, 23631, 23632, 23633, 23634, 23635, 23636, 23640, 23641, 23643, 23644, 23676, 32311, 32325, 32326, 32327, 32328, 32330, 32336, 32337, 32338, 23416, 23419, 23433, 23476, 23538, 23540, 23696, 21133, 23417, 23421, 23422, 23425, 23426, 23430, 23431, 23437, 23446, 23454, 23455, 23456, 23457, 23460, 23464, 23469, 23470, 23471, 23472, 23473, 23474, 23475, 23477, 23478, 23480, 23481, 23483, 23680, 23681, 23682, 23683, 23467, 32340, 32318, 23678, 32316, 32317, 32319, 18408, 21134, 23810, 23101, 11132, 11800, 11801, 11802, 11803, 23104, 23131, 23132, 23434, 12085, 30003, 32339, 32341, 32342, 32345, 32346, 32347, 32350, 32351, 32355

其它组同主题候选（供协调者/跨组实现参考，共 160 个，列前 30）：11106(core), 11120(core), 11130(core), 11131(core), 11611(core), 11804(core), 12000(core), 12001(core), 12002(core), 12084(core), 12089(core), 12093(core), 12110(social), 12114(core), 12521(core), 12821(core), 12823(core), 15301(core), 15309(battle), 15367(battle), 15429(battle), 15650(social), 18107(social), 18108(battle), 18115(battle), 18126(social), 18218(social), 18407(battle), 18415(battle), 20201(battle) 等

## 签到（候选 10，列出 10）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 12543 | 签到 | 字段 sign；片段 sign | sendfn×1, call×1, recv×1 | 6 字段 | implemented |
| 12544 | 签到 | 字段 sign；片段 sign | sendfn×1, call×1, recv×1 | 5 字段 | implemented |
| 12545 | 签到 | 字段 sign；片段 sign | sendfn×1, call×1, recv×1 | 5 字段 | implemented |
| 23577 | 签到 | 字段 sign；片段 sign | sendfn×1, call×1, recv×1 | 4 字段 | implemented |
| 23695 | 签到 | 字段 sign；片段 sign | sendfn×1, call×1, recv×1 | 2 字段 | implemented |
| 23643 | 签到 | 字段 sign；片段 sign | call×1, recv×1 | 4 字段 | implemented |
| 23676 | 签到 | 字段 sign；片段 sign | call×1, recv×1 | 3 字段 | partial |
| 32244 | 签到 | 字段 sign；片段 sign | call×1, recv×1 | 2 字段 | implemented |
| 32103 | 签到 | 字段 final_sign | call×1, recv×1 | 9 字段 | implemented |
| 32107 | 签到 | 字段 join_sign | call×1, recv×1 | 5 字段 | implemented |

其它组同主题候选（供协调者/跨组实现参考，共 22 个）：11401(core), 12015(social), 12016(social), 12048(core), 12525(core), 13333(core), 13415(core), 13432(core), 13438(core), 15420(battle), 16030(core), 16309(battle), 18001(battle), 18304(battle), 18327(battle), 21150(social), 21501(battle), 22102(core), 23533(social), 23579(social), 32109(social), 32240(battle)

## 充值/订单/支付（候选 67，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 21133 | 充值/订单/支付 | 字段 acc_charge,daily_charged；控制器 ChargeCtrl；片段 charge | sendfn×1, call×1, recv×1 | 8 字段 | implemented |
| 11117 | 充值/订单/支付 | 模块 chargectrl.ts；字段 charge_id,order_id | call×1, recv×1 | 5 字段 | implemented |
| 23104 | 充值/订单/支付 | 字段 is_charge；控制器 OrderCtrl；片段 order | sendfn×1, call×1, recv×1 | 1 字段 | implemented |
| 23430 | 充值/订单/支付 | 字段 charge_exp；控制器 ChargeCtrl；片段 charge | sendfn×1, call×1, recv×1 | 12 字段 | implemented |
| 11800 | 充值/订单/支付 | 字段 is_get_charge；控制器 ChargeCtrl；片段 charge | sendfn×1, call×1, recv×1 | 7 字段 | implemented |
| 23458 | 充值/订单/支付 | 字段 charge_id；控制器 ChargeCtrl；片段 charge | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 23583 | 充值/订单/支付 | 字段 charge_id；控制器 ChargeCtrl；片段 charge | sendfn×1, call×1, recv×1 | 2 字段 | implemented |
| 23678 | 充值/订单/支付 | 模块 fchargectrl.ts；控制器 ChargeCtrl；片段 charge | call×1, recv×1 | 3 字段 | implemented |
| 11122 | 充值/订单/支付 | 模块 chargectrl.ts；字段 charge_id | sendfn×1, call×1, recv×1 | 2 字段 | implemented |
| 13420 | 充值/订单/支付 | 字段 pay_count,use_pay_count | call×1, recv×1 | 8 字段 | implemented |
| 16500 | 充值/订单/支付 | 控制器 ChargeCtrl；片段 charge | call×3, recv×1 | 3 字段 | implemented |
| 12021 | 充值/订单/支付 | 控制器 ChargeCtrl；片段 charge | sendfn×1, call×1, recv×1 | 4 字段 | implemented |

其余候选（低置信/同主题）：12440, 12723, 18124, 18129, 18216, 21129, 21130, 21132, 21134, 22202, 23424, 23426, 23535, 32318, 32335, 18424, 18429, 22251, 22253, 22255, 23605, 23614, 23625, 23635, 23641, 32275, 32311, 32319, 32338, 23101, 22204, 18102, 18128, 18215, 18402, 18428, 21100, 23416, 23425, 23454, 23469, 23595, 23680, 31726, 23467, 23604, 23613, 23624, 23634, 23640, 32100, 32317, 32325, 32341, 32345

其它组同主题候选（供协调者/跨组实现参考，共 61 个，列前 30）：11101(core), 11115(core), 11119(battle), 11602(social), 11640(social), 12401(core), 12521(core), 12705(core), 13402(core), 13403(core), 13410(core), 13419(social), 15327(social), 15445(social), 16001(battle), 16004(core), 16400(battle), 16802(battle), 16806(battle), 16850(battle), 21101(social), 21102(social), 21110(social), 21111(social), 21112(social), 21120(social), 21121(social), 21122(core), 21123(social), 21124(social) 等

## 礼包/福利/奖励（候选 79，列出 12）

| id | 语义推测 | 依据（字段/模块/控制器/片段关键词） | 客户端使用 | 回包 | 当前状态 |
|---:|---|---|---|---|---|
| 18102 | 礼包/福利/奖励 | 字段 gift_id,reward | sendfn×1, call×3, recv×1 | 14 字段 | implemented |
| 18402 | 礼包/福利/奖励 | 字段 gift_id,reward | call×3, recv×1 | 20 字段 | implemented |
| 23454 | 礼包/福利/奖励 | 字段 gift_id,reward | sendfn×1, call×1, recv×1 | 16 字段 | implemented |
| 23595 | 礼包/福利/奖励 | 字段 gift_id,award | sendfn×1, call×1, recv×1 | 7 字段 | partial |
| 23680 | 礼包/福利/奖励 | 字段 gift_id,reward | sendfn×1, call×1, recv×1 | 16 字段 | implemented |
| 32100 | 礼包/福利/奖励 | 字段 gift_id,award | call×1, recv×1 | 7 字段 | partial |
| 32345 | 礼包/福利/奖励 | 字段 gift_id,award | 未引用 | 7 字段 | stub |
| 23458 | 礼包/福利/奖励 | 字段 reward；片段 gift | sendfn×1, call×1, recv×1 | 3 字段 | implemented |
| 23538 | 礼包/福利/奖励 | 字段 reward；片段 reward | sendfn×1, call×1, recv×1 | 9 字段 | implemented |
| 23650 | 礼包/福利/奖励 | 字段 reward；片段 reward | sendfn×1, call×1, recv×1 | 9 字段 | implemented |
| 11800 | 礼包/福利/奖励 | 字段 reward | sendfn×1, call×1, recv×1 | 7 字段 | implemented |
| 11803 | 礼包/福利/奖励 | 字段 reward | sendfn×1, call×1, recv×1 | 3 字段 | implemented |

其余候选（低置信/同主题）：12723, 16801, 18118, 18124, 18129, 18216, 22202, 22204, 23470, 23480, 23583, 23584, 23591, 23596, 23685, 27501, 27503, 27504, 31726, 31727, 32318, 18418, 18424, 18429, 23601, 23603, 23605, 23611, 23612, 23614, 23621, 23623, 23625, 23631, 23633, 23635, 23636, 23641, 23678, 32101, 32270, 32271, 30103, 18128, 18215, 18428, 23416, 23417, 23425, 23426, 23430, 23434, 23457, 23536, 23555, 23683, 23467, 23604, 23613, 23624, 23634, 23640, 32317, 32328, 32341, 32342, 32346

其它组同主题候选（供协调者/跨组实现参考，共 98 个，列前 30）：11130(core), 11640(social), 11641(core), 12078(core), 12501(core), 12505(core), 12506(core), 12702(core), 12703(core), 12704(core), 12705(core), 12707(battle), 12711(core), 12720(social), 12721(social), 12828(core), 13433(battle), 13437(battle), 15020(battle), 15327(social), 15332(core), 15370(battle), 15386(battle), 15397(battle), 15400(social), 15607(battle), 15900(battle), 16000(battle), 16300(social), 16800(battle) 等

# ws_auth 与特殊协议

| id | 组 | 状态 | 说明 |
|---:|---|---|---|
| 10000 | ws_auth | implemented | ws-auth: 由 ws/gateway.js 特判实现（握手/心跳/登录/建角/改名/进角），不在 systems dispatch 注册表 |
| 10002 | ws_auth | implemented | ws-auth: 由 ws/gateway.js 特判实现（握手/心跳/登录/建角/改名/进角），不在 systems dispatch 注册表 |
| 10004 | ws_auth | implemented | ws-auth: 由 ws/gateway.js 特判实现（握手/心跳/登录/建角/改名/进角），不在 systems dispatch 注册表 |
| 10005 | ws_auth | implemented | ws-auth: 由 ws/gateway.js 特判实现（握手/心跳/登录/建角/改名/进角），不在 systems dispatch 注册表 |
| 10006 | ws_auth | implemented | ws-auth: 由 ws/gateway.js 特判实现（握手/心跳/登录/建角/改名/进角），不在 systems dispatch 注册表 |
| 11716 | ws_auth | implemented | ws-auth: 由 ws/gateway.js 特判实现（握手/心跳/登录/建角/改名/进角），不在 systems dispatch 注册表 |

- **10003** 只在 s1toc2 中存在（服务端在 10005 成功后主动推送），不在 c1tos2 的 1502 行里；不要把它写进覆盖矩阵 C→S 行。
- **10001** 也不在 c1tos2（踢回登录提示的 S→C）。
- ws 网关特判的 10000/10002/10004/10005/10006/11716 计入 implemented（handlerPath=ws/gateway.js，registered=false）；其余 implemented/partial 为 systems dispatch 注册。B2 一致性校验已把两者统一口径。
- 7 个 cs-only id（11603, 11607, 17104, 21206, 22208, 23136, 30010）没有 s1toc2 回包 schema，dispatch 默认忽略；它们的 handler 若需要推送，必须用 `ctx.send(otherId, obj)`。

---

完整字段、`usageSnippet` 摘要、`tags`、`modules`、`controllers`、`responseSchema` 见 `coverage-matrix.json`；注册表原始导出见 `registration-export.json`。
