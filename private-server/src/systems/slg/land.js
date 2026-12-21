// SLG 领地 / 领土业务入口（78 条协议）
//   - 极境决战（jxjzctrl.ts）：31700–31724, 31726–31730（30 条）
//   - 巅峰对决（hilltopctrl.ts）：31800–31803, 31805–31817（17 条）
//   - 粮仓运镖（granaryctrl.ts）：31900–31906, 31908–31910（10 条）
//   - 圣域争霸（xkcholylandctrl.ts）：32100–32109, 32111–32121（21 条）
import { registerHandlers } from "../ext-helpers.js";
import { createJxjzHandlers } from "./land-jxjz.js";
import { createHilltopHandlers } from "./land-hilltop.js";
import { createGranaryHandlers, runLandSchedulerTick } from "./land-granary.js";
import { createHolylandHandlers } from "./land-holyland.js";

const DEFAULT_PATH = "systems/slg/land.js";

export default {
  async register(dispatch, deps) {
    const protocol = deps.protocol;
    const defs = [
      ...createJxjzHandlers(protocol),
      ...createHilltopHandlers(protocol),
      ...createGranaryHandlers(protocol),
      ...createHolylandHandlers(protocol),
    ];
    const registered = registerHandlers(dispatch, protocol, defs, DEFAULT_PATH);
    if (deps?.scheduler && typeof deps.scheduler.registerJob === "function") {
      deps.scheduler.registerJob("slg-land-tick", {
        intervalMs: 30000,
        run: (tickCtx) => runLandSchedulerTick({ ...tickCtx, protocol }),
      });
    }
    return { registered };
  },
};
