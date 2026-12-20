// Activities Extra Batch B 入口（48 协议：xkbstpctrl.ts 9 + dtlsctrl.ts 16 + xkwjmjctrl.ts 16 + 235xx 补齐 7）。
import { registerHandlers } from "../ext-helpers.js";
import { buildBstpHandlers } from "./act-extra-b-bstp.js";
import { buildDtlsHandlers } from "./act-extra-b-dtls.js";
import { buildWjmjHandlers } from "./act-extra-b-wjmj.js";
import { buildMissingHandlers } from "./act-extra-b-missing.js";

const DEFAULT_PATH = "systems/activities/act-extra-b.js";

export default {
  async register(dispatch, deps) {
    const protocol = deps?.protocol || dispatch.proto;
    const defs = [
      ...buildBstpHandlers(protocol),
      ...buildDtlsHandlers(protocol),
      ...buildWjmjHandlers(protocol),
      ...buildMissingHandlers(protocol),
    ];
    return registerHandlers(dispatch, protocol, defs, DEFAULT_PATH);
  },
};
