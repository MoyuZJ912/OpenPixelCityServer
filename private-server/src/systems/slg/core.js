// SLG 核心系统入口（slglikectrl.ts + xkhjctrl.ts，共 72 条协议）。
import { registerHandlers } from "../ext-helpers.js";
import { DEFAULT_PATH } from "./core-shared.js";
import { buildSlgHandlers } from "./core-slg.js";
import { buildXkhjHandlers } from "./core-xkhj.js";

export default {
  async register(dispatch, deps) {
    const protocol = deps?.protocol;
    if (!protocol) throw new Error("systems/slg/core.js requires deps.protocol");
    const defs = [
      ...buildSlgHandlers(protocol),
      ...buildXkhjHandlers(protocol),
    ];
    return registerHandlers(dispatch, protocol, defs, DEFAULT_PATH);
  },
};
