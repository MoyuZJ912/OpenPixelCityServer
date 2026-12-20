// 指尖像素城 · battle 组协议注册入口。
//
// 只注册 group-assignment.json 中 battle 段的 C→S 协议；15000–15015 /
// 15300–15346 已按协调裁决归 systems-social，ws-auth 段（10000/10002/10004/
// 10005/10006/11716）与核心 10003 不在本组注册。
//
// 分组：
//   地下城/试炼  16800 16802 16805 16806 16807 16824（读/写/扫荡，推 16803）
//   深境试炼     16850 16851 16853 16854 16855（读/写，推 16852）
//   战令         23100（读 player.state.battlePass；写 23101 归 economy）
//   征战关卡     15900 15901 15903 15904 15905（读/写，推 15902）
//   竞技场       21600 21601 21603 21606 21610（读/写，推 21602+21609）
//   活动 Boss    23660 23661 23690（读/写）
//   守卫战/波次  16900 16902 16904 16905 16906（读/写，推 16903）
import dungeon from "./dungeon.js";
import realm from "./realm.js";
import pass from "./pass.js";
import stage from "./stage.js";
import arena from "./arena.js";
import boss from "./boss.js";
import expedition from "./expedition.js";
import rank from "./rank.js";
import city from "./city.js";
import guide from "./guide.js";
import archMonster from "./arch-monster.js";
import mainline from "./mainline.js";
import travel from "./travel.js";

const groups = [dungeon, realm, pass, stage, arena, boss, expedition, rank, city, guide, archMonster, mainline, travel];

export default {
  async register(dispatch, deps) {
    let n = 0;
    for (const group of groups) {
      if (group && typeof group.register === "function") {
        await group.register(dispatch, deps);
        n += 1;
      }
    }
    return n;
  },
};
