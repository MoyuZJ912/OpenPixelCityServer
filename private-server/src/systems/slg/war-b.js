// SLG War Batch B 入口（mazectrl.ts + kfdanctrl.ts + jzhyctrl.ts + 缺失协议 32000 — 共 49 条 C->S 协议）
import { registerHandlers } from "../ext-helpers.js";
import { buildMazeHandlers } from "./war-b-maze.js";
import { buildKfdanHandlers, runWarBWeekTick } from "./war-b-kfdan.js";
import { buildJzhyHandlers } from "./war-b-jzhy.js";
import { buildMissingHandlers } from "./war-b-missing.js";

const DEFAULT_PATH = "systems/slg/war-b.js";

export default {
  name: "slg-war-b",
  async register(dispatch, deps = {}) {
    const protocol = deps.protocol;
    if (!protocol) return 0;
    const defs = [
      ...buildMazeHandlers({ protocol }),
      ...buildKfdanHandlers({ protocol }),
      ...buildJzhyHandlers({ protocol }),
      ...buildMissingHandlers({ protocol }),
    ];
    const registered = registerHandlers(dispatch, protocol, defs, DEFAULT_PATH);
    if (deps?.scheduler && typeof deps.scheduler.registerJob === "function") {
      deps.scheduler.registerJob("slg-war-b-tick", {
        intervalMs: 0,
        onWeek: (tickCtx) => runWarBWeekTick({ ...tickCtx, protocol }),
      });
    }
    return registered;
  },
};
