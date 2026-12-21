// Activities Extra Batch A entry point (55 protocol IDs):
//   - yytxctrl.ts        (22): 18200-18207, 18209-18213, 18215-18223
//   - onlineawardctrl.ts (2):  22200-22201
//   - ghctrl.ts          (11): 22250-22256, 32316-32319
//   - zbookctrl.ts       (10): 23700-23709
//   - pmactctrl.ts       (10): 23807, 23808, 23811, 23812, 23815-23817, 23820-23822
import { registerHandlers } from "../ext-helpers.js";
import { buildOnlineAndGhHandlers } from "./act-extra-a-online-gh.js";
import { buildZbookHandlers } from "./act-extra-a-zbook.js";
import { buildPmactHandlers } from "./act-extra-a-pmact.js";
import { buildYytxHandlers, registerYytxJobs } from "./act-extra-a-yytx.js";

const DEFAULT_PATH = "systems/activities/act-extra-a.js";

export default {
  async register(dispatch, deps = {}) {
    const protocol = deps.protocol || dispatch.protocol;
    const defs = [
      ...buildYytxHandlers(protocol),
      ...buildOnlineAndGhHandlers(protocol),
      ...buildZbookHandlers(protocol),
      ...buildPmactHandlers(protocol),
    ];
    const count = registerHandlers(dispatch, protocol, defs, DEFAULT_PATH);
    registerYytxJobs(deps.scheduler || dispatch.scheduler, { ...deps, protocol });
    return count;
  },
};
