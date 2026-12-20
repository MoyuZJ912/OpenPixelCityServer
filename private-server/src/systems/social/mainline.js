// 主线冒险章节完成（16005，group-assignment: social）。
import { mainlineCompleteChapter } from "../battle/mainline.js";

const PATH = "systems/social/mainline.js";

export function registerMainline(dispatch) {
  dispatch.register(16005, (ctx) => mainlineCompleteChapter(ctx), {
    status: "implemented",
    path: PATH,
    note: "16005 章节完成：确认目标章节全部 guard 已通关后写入 locked chapter，推进主线 type=105 并刷新引导",
  });
}

export default { registerMainline };
