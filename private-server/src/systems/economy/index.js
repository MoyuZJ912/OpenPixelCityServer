// economy 组：商店/抽卡/签到/福利/充值与 181xx 虚空秘境活动。
//
// register(dispatch, deps) -> 只注册本组负责的 C→S 协议 id；不注册
// ws-auth 的 10000/10001/10002/10004/10005/10006/11716（10003 为推送）。
import { makeEconomyApi } from "./state.js";
import { registerMj } from "./mj.js";
import { registerSign } from "./sign.js";
import { registerWish } from "./wish.js";
import { registerShops } from "./shops.js";
import { registerCharge } from "./charge.js";
import { registerChargeTabs } from "./charge-tabs.js";
import { registerChargeP1 } from "./charge-p1.js";
import { registerPrivilege } from "./privilege.js";
import { registerSkin } from "./skin.js";
import { registerWelfareP2 } from "./welfare-p2.js";
import { registerShop } from "./shop.js";
import { registerBattlePass } from "./battlepass.js";
import { registerOfficer } from "./officer.js";
import { registerRecruit } from "./recruit.js";
import { registerRuneRecruit } from "./recruit-rune.js";
import { registerBeastRecruit } from "./recruit-beast.js";
import { registerHoly } from "./holy.js";

export default {
  async register(dispatch, deps) {
    const api = makeEconomyApi(deps || {});
    registerMj(dispatch, api);
    registerSign(dispatch, api);
    registerWish(dispatch, api);
    registerShops(dispatch, api);
    registerCharge(dispatch, api);
    registerChargeTabs(dispatch, api);
    registerChargeP1(dispatch, api);
    registerPrivilege(dispatch, api);
    registerSkin(dispatch, api);
    registerWelfareP2(dispatch, api);
    registerShop(dispatch, api);
    registerBattlePass(dispatch, api);
    registerOfficer(dispatch);
    registerRecruit(dispatch, api);
    registerRuneRecruit(dispatch);
    registerBeastRecruit(dispatch);
    registerHoly(dispatch);
  },
};
