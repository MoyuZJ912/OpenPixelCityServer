// Extended social subsystems entry point (chatctrl / friendctrl / unionctrl / xkfhallctrl / missing).
// Registers 113 protocol handlers across 5 submodules (incl. cs-only side-effect handlers 11603/11607).
import { registerChatExt } from "./chat-ext.js";
import { registerFriendExt } from "./friend-ext.js";
import { registerUnionExt } from "./union-ext.js";
import { registerFhallExt } from "./fhall-ext.js";
import { registerMissing } from "./missing.js";

export default {
  async register(dispatch, deps) {
    let count = 0;
    count += registerChatExt(dispatch, deps);
    count += registerFriendExt(dispatch, deps);
    count += registerUnionExt(dispatch, deps);
    count += registerFhallExt(dispatch, deps);
    count += registerMissing(dispatch, deps);
    return count;
  },
};
