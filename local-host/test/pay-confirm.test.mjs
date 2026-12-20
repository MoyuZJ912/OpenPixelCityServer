import test from "node:test";
import assert from "node:assert/strict";
import {
  PAY_CANCEL_MSG,
  applyPayDecision,
  extractPayFields,
  payCancelResult,
  paySuccessResult,
  requestPayConfirm,
  summarizePayFields,
} from "../web/pay-confirm.js";

function makeCallbacks() {
  const ok = [];
  const fail = [];
  const logs = [];
  return {
    ok,
    fail,
    logs,
    callbacks: {
      ok: (result) => ok.push(result),
      fail: (result) => fail.push(result),
    },
    log: (...args) => logs.push(args.map(String).join(" ")),
  };
}

test("同意购买调用 ok 一次，返回现有成功结构", () => {
  const c = makeCallbacks();
  const outcome = applyPayDecision("confirm", c.callbacks, { log: c.log });
  assert.equal(c.ok.length, 1);
  assert.equal(c.fail.length, 0);
  assert.deepEqual(c.ok[0], { state: 0, code: 0, msg: "ok", data: {} });
  assert.deepEqual(c.ok[0], paySuccessResult());
  assert.equal(outcome.decision, "confirm");
  assert.match(c.logs.join("\n"), /回调成功/);
});

test("取消购买调用 fail 一次，带失败信息且不调用 ok", () => {
  const c = makeCallbacks();
  const outcome = applyPayDecision("cancel", c.callbacks, { log: c.log });
  assert.equal(c.ok.length, 0);
  assert.equal(c.fail.length, 1);
  assert.deepEqual(c.fail[0], {
    state: 1,
    code: -1,
    msg: PAY_CANCEL_MSG,
    errMsg: "pay:cancel",
    canceled: true,
  });
  assert.deepEqual(c.fail[0], payCancelResult());
  assert.equal(outcome.decision, "cancel");
  assert.match(c.logs.join("\n"), /回调失败/);
});

test("回调抛错不会阻断日志和后续流程", () => {
  const logs = [];
  assert.doesNotThrow(() => applyPayDecision("confirm", {
    ok: () => { throw new Error("boom"); },
    fail: () => { throw new Error("should not run"); },
  }, { log: (...args) => logs.push(args.map(String).join(" ")) }));
  assert.match(logs.join("\n"), /回调异常/);
  assert.match(logs.join("\n"), /回调成功/);
  assert.doesNotThrow(() => applyPayDecision("cancel", {
    ok: () => { throw new Error("should not run"); },
    fail: () => { throw new Error("boom"); },
  }, { log: (...args) => logs.push(args.map(String).join(" ")) }));
});

test("商品/金额/订单字段白名单，不把 token 等任意字段带进弹窗", () => {
  const fields = extractPayFields({
    dpt: "月卡",
    dmoney: "30",
    doid: "ORDER-LOCAL-1",
    productid: "p1",
    paymentType: "local",
    drname: "PixelTest",
    dsid: "1",
    token: "SECRET_TOKEN",
    secret: "DO_NOT_SHOW",
  });
  const text = JSON.stringify(fields);
  assert.match(text, /月卡/);
  assert.match(text, /30/);
  assert.match(text, /ORDER-LOCAL-1/);
  assert.match(text, /p1/);
  assert.equal(text.includes("SECRET_TOKEN"), false);
  assert.equal(text.includes("DO_NOT_SHOW"), false);
  assert.match(summarizePayFields(fields), /商品=月卡/);
  assert.match(summarizePayFields([]), /未提供/);
});

test("requestPayConfirm 在无 DOM 的 Node 环境安全走成功，不抛错", () => {
  const c = makeCallbacks();
  const outcome = requestPayConfirm({}, { dpt: "月卡", dmoney: "30" }, c.callbacks, { log: c.log });
  assert.equal(c.ok.length, 1);
  assert.equal(c.fail.length, 0);
  assert.equal(outcome.decision, "confirm");
  assert.match(c.logs.join("\n"), /无 DOM/);
  assert.doesNotThrow(() => requestPayConfirm({}, { doid: "local" }, {}));
});
