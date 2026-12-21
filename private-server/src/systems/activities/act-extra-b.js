// Activities Extra Batch B 入口（48 协议：xkbstpctrl.ts 9 + dtlsctrl.ts 16 + xkwjmjctrl.ts 16 + 235xx 补齐 7）。
import { registerHandlers } from "../ext-helpers.js";
import { buildBstpHandlers, registerBstpJobs } from "./act-extra-b-bstp.js";
import { buildDtlsHandlers, registerDtlsJobs } from "./act-extra-b-dtls.js";
import { buildWjmjHandlers, registerWjmjJobs } from "./act-extra-b-wjmj.js";
import { buildMissingHandlers } from "./act-extra-b-missing.js";

const DEFAULT_PATH = "systems/activities/act-extra-b.js";

export default {
  async register(dispatch, deps = {}) {
    const protocol = deps?.protocol || dispatch.proto;
    const defs = [
      ...buildBstpHandlers(protocol),
      ...buildDtlsHandlers(protocol),
      ...buildWjmjHandlers(protocol),
      ...buildMissingHandlers(protocol),
    ];
    const count = registerHandlers(dispatch, protocol, defs, DEFAULT_PATH);
    const scheduler = deps.scheduler || dispatch.scheduler;
    registerBstpJobs(scheduler, { ...deps, protocol });
    registerDtlsJobs(scheduler, { ...deps, protocol });
    registerWjmjJobs(scheduler, { ...deps, protocol });
    return count;
  },
};
