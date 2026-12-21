// Guild / Army extended protocols (armyctrl.ts — 77 core + 32 extended 153xx = 109 protocol IDs).
// Aligns read-only with __xk_social_system__ (xkSocialDb.guilds);
// persists state in player.state.guildwar.army and __xk_army_ext_system__ (armyExtDb).
import { registerHandlers } from "../ext-helpers.js";
import { ARMY_PATH, checkOnlineGuildDepartures, pushGuildLeaveNotification } from "./army-common.js";
import { buildArmyCoreHandlers } from "./army-core.js";
import { buildArmyTechJadeHandlers } from "./army-tech-jade.js";
import { buildArmyEventHandlers, tickEscortProgress } from "./army-events.js";
import { buildArmyMissingHandlers, runArmyDailyReset, runArmyWeeklySettlement } from "./army-missing.js";

export { pushGuildLeaveNotification };

export async function register(dispatch, deps = {}) {
  const protocol = deps.protocol || dispatch.protocol;
  if (!protocol) throw new Error("army.register requires protocol");
  const defs = [
    ...buildArmyCoreHandlers(protocol),
    ...buildArmyTechJadeHandlers(protocol),
    ...buildArmyEventHandlers(protocol),
    ...buildArmyMissingHandlers(protocol),
  ];
  const count = registerHandlers(dispatch, protocol, defs, ARMY_PATH);
  if (deps?.scheduler && typeof deps.scheduler.registerJob === "function") {
    deps.scheduler.registerJob("army-daily-weekly-reset", {
      intervalMs: 15000,
      onDay: (tickCtx) => runArmyDailyReset({ ...tickCtx, config: tickCtx.config || deps.config, store: tickCtx.store || deps.store, hub: tickCtx.hub || deps.hub }),
      onWeek: (tickCtx) => runArmyWeeklySettlement({ ...tickCtx, config: tickCtx.config || deps.config, store: tickCtx.store || deps.store, hub: tickCtx.hub || deps.hub }),
      run: (tickCtx) => {
        const store = tickCtx.store || deps.store;
        const hub = tickCtx.hub || deps.hub;
        const config = tickCtx.config || deps.config;
        checkOnlineGuildDepartures(store, hub, tickCtx.nowSec);
        tickEscortProgress({ ...tickCtx, store, hub, config });
      },
    });
  }
  return count;
}

export default { register };
