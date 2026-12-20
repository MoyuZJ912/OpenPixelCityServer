// 协调者维护：汇总各系统组注册入口。系统组只导出 default { register(dispatch, deps) }。
import core from "./core/index.js";
import battle from "./battle/index.js";
import social from "./social/index.js";
import economy from "./economy/index.js";
import actCoreA from "./activities/act-core-a.js";
import actCoreB from "./activities/act-core-b.js";
import actCoreC from "./activities/act-core-c.js";
import actExtraA from "./activities/act-extra-a.js";
import actExtraB from "./activities/act-extra-b.js";
import army from "./guildwar/army.js";
import gwar from "./guildwar/gwar.js";
import slgCore from "./slg/core.js";
import slgLand from "./slg/land.js";
import slgWarA from "./slg/war-a.js";
import slgWarB from "./slg/war-b.js";
import socialExt from "./social-ext/index.js";
import towerdef from "./towerdef/index.js";
import heroExt from "./core-ext/hero-ext.js";
import growthExt from "./core-ext/growth-ext.js";
import miscExt from "./core-ext/misc-ext.js";

export async function registerAll(dispatch, deps) {
  const groups = [
    core,
    battle,
    social,
    economy,
    actCoreA,
    actCoreB,
    actCoreC,
    actExtraA,
    actExtraB,
    army,
    gwar,
    slgCore,
    slgLand,
    slgWarA,
    slgWarB,
    socialExt,
    towerdef,
    heroExt,
    growthExt,
    miscExt,
  ];
  let n = 0;
  for (const g of groups) {
    if (g && typeof g.register === "function") {
      await g.register(dispatch, deps);
      n++;
    }
  }
  return n;
}
