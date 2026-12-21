// SLG 核心系统入口（slglikectrl.ts + xkhjctrl.ts，共 72 条协议）。
import { registerHandlers } from "../ext-helpers.js";
import { DEFAULT_PATH } from "./core-shared.js";
import {
  buildSlgHandlers,
  runSlgCoreSchedulerTick,
  runSlgCoreDayTick,
  runSlgCoreWeekTick,
} from "./core-slg.js";
import { buildXkhjHandlers } from "./core-xkhj.js";

export default {
  async register(dispatch, deps) {
    const protocol = deps?.protocol;
    if (!protocol) throw new Error("systems/slg/core.js requires deps.protocol");
    const defs = [
      ...buildSlgHandlers(protocol),
      ...buildXkhjHandlers(protocol),
    ];
    const registered = registerHandlers(dispatch, protocol, defs, DEFAULT_PATH);
    if (deps?.scheduler && typeof deps.scheduler.registerJob === "function") {
      deps.scheduler.registerJob("slg-core-tick", {
        intervalMs: 30000,
        run: (tickCtx) => runSlgCoreSchedulerTick({ ...tickCtx, protocol }),
        onDay: (tickCtx) => runSlgCoreDayTick({ ...tickCtx, protocol }),
        onWeek: (tickCtx) => runSlgCoreWeekTick({ ...tickCtx, protocol }),
      });
    }
    return registered;
  },
};
