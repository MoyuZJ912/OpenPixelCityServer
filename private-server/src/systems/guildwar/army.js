// Guild / Army extended protocols (armyctrl.ts — 77 core + 32 extended 153xx = 109 protocol IDs).
// Aligns read-only with __xk_social_system__ (xkSocialDb.guilds);
// persists state in player.state.guildwar.army and __xk_army_ext_system__ (armyExtDb).
import { registerHandlers } from "../ext-helpers.js";
import { ARMY_PATH } from "./army-common.js";
import { buildArmyCoreHandlers } from "./army-core.js";
import { buildArmyTechJadeHandlers } from "./army-tech-jade.js";
import { buildArmyEventHandlers } from "./army-events.js";
import { buildArmyMissingHandlers } from "./army-missing.js";

export async function register(dispatch, deps = {}) {
  const protocol = deps.protocol || dispatch.protocol;
  if (!protocol) throw new Error("army.register requires protocol");
  const defs = [
    ...buildArmyCoreHandlers(protocol),
    ...buildArmyTechJadeHandlers(protocol),
    ...buildArmyEventHandlers(protocol),
    ...buildArmyMissingHandlers(protocol),
  ];
  return registerHandlers(dispatch, protocol, defs, ARMY_PATH);
}

export default { register };
